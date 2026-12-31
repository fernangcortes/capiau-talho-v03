// Gerenciador de Painéis: Transcrição, Timelines, Temas e Fila de Tarefas.
import { STATE } from "./state.js";
import { CapIAuAPI, extractApiErrorDetail, formatRealignFeedback } from "./api.js";
import { formatTimecode, showAnnotationModal } from "./player.js";
import { parseQuery, evaluateAST } from "./searchParser.js";
import { CapiauTimelineRenderer } from "./timelineRenderer.js";
import { CapiauTimelineInteraction } from "./timelineInteraction.js";
import {
    TIMELINE_STATE,
    TIMELINE_HISTORY,
    secondsToFrames,
    SPEECH_INSERT_MODES,
    getSavedSpeechInsertMode,
    setSavedSpeechInsertMode
} from "./timelineState.js";
import { showConfirmPopover, showConfirmModal, showPromptDialog, pedirDivisaoDeFala, confirmNLE, promptNLE } from "./dialogs.js";
import { cortesParaSalvar } from "./timelinePersistencia.js";
import { getActiveElement, getActiveQuerySelector } from "./workspaceManager.js";
import { WaveformManager } from "./waveformManager.js";
import { abrirPainelTimelines } from "./abrirTimeline.js";
import { abrirImportacao } from "./importarTimeline.js";
import { mostrarSemFala } from "./situacaoFala.js";
import { tempoCurto } from "./falasInspetor.js";
import { renderVocabularioBar } from "./vocabularioUI.js";
import { ligarArrasteDeFalas, midiaDeFala } from "./arrasteTimeline.js";
import { KEYMAP_SERVICE, COMMANDS_CATALOG, COMMAND_CATEGORIES, PRESET_NAMES } from "./keymapService.js";

// O botão do painel vazio usa o mesmo caminho de "Transcrever Vídeo Atual" (confere os nomes antes)
const pedirTranscricao = () => document.getElementById("btn-transcribe-now")?.click();

export class PanelsManager {
    constructor() {
        this.transcriptContainer = document.getElementById("transcript-container");
        this.visionContainer = document.getElementById("vision-feed-scroll");
        this.themesContainer = document.getElementById("theme-list");
        this.tasksContainer = document.getElementById("tasks-container");
        this.tasksFeed = document.getElementById("tasks-feed-scroll");
        this.lastTasksState = {}; // Para monitoramento de mudança de estado de tarefas
        this._lastTasks = {};     // Último payload de tarefas (para re-render nos toggles)
        this._renderedTaskKeys = new Set(); // Chaves que já executaram a animação mágica de entrada
        // Preferências da aba Tarefas (persistidas): miniaturas ON por padrão, compacto OFF
        this.tasksShowThumbs = localStorage.getItem("tasks-show-thumbs") !== "false";
        this.tasksCompact = localStorage.getItem("tasks-compact") === "true";
        this.previousTimelineVideoIds = new Set();
        this.inspectorShowWords = localStorage.getItem("inspector-show-words") !== "false";
        this.currentInspectedDialogue = null;
        this._preserveInspectorOnNextRender = false;
        
        // Inicializa o novo renderizador Canvas e interações
        this.timelineRenderer = new CapiauTimelineRenderer();
        this.timelineInteraction = new CapiauTimelineInteraction(this.timelineRenderer);

        WaveformManager.addListener((vidId) => {
            if (this.currentInspectedDialogue) {
                const curVid = this.currentInspectedDialogue.video_id || (STATE.activeVideo ? STATE.activeVideo.id : null);
                if (Number(vidId) === Number(curVid)) {
                    this.renderInspectorWaveform(this.currentInspectedDialogue);
                }
            }
        });
        
        // Expõe no window para sincronização com pop-outs (WorkspaceManager)
        window.panelsManager = this;
        window.timelineRenderer = this.timelineRenderer;
        window.timelineInteraction = this.timelineInteraction;
        
        this.btnCluster = document.getElementById("btn-cluster");
        this.btnSaveTimeline = document.getElementById("btn-save-timeline");
        this.btnExportTimeline = document.getElementById("btn-export-timeline");

        // Diálogo de exportação
        this.exportModal = document.getElementById("export-timeline-modal");
        this.exportListEl = document.getElementById("export-timeline-list");
        this.exportFormatChoice = document.getElementById("export-format-choice");
        this.exportFormatHint = document.getElementById("export-format-hint");
        this.exportWarning = document.getElementById("export-warning");
        this.btnConfirmExport = document.getElementById("btn-confirm-export");
        this.exportTimelines = [];

        // Importação (caminho inverso do export; o painel vive em importarTimeline.js)
        this.btnImportTimeline = document.getElementById("btn-import-timeline");

        // Scissors Mode
        this.btnScissors = document.getElementById("btn-scissors");
        
        this.init();
    }

    init() {
        STATE.on("activeVideoChanged", (video) => this.onVideoChanged(video));
        STATE.on("transcriptUpdated", (dialogues) => this.renderTranscript(dialogues));
        this.initTranscriptTextSelection();
        this.initFalasLadoALado();
        this.initArrasteDeFalas();
        STATE.on("visionFramesUpdated", (frames) => this.renderVision(frames));
        STATE.on("timelineCutsUpdated", (cuts) => {
            this.renderTimeline(cuts);
            this.syncTimelineVideoThumbnails(cuts);
        });
        STATE.on("activeSequenceChanged", () => {
            if (typeof this.renderTrackHeaders === "function") {
                this.renderTrackHeaders();
            }
            this.renderTimeline(STATE.activeTimelineCuts);
            this.syncTimelineVideoThumbnails(STATE.activeTimelineCuts);
        });
        STATE.on("scissorsModeChanged", (active) => this.toggleScissorsUI(active));
        STATE.on("projectChanged", () => {
            this.allThemes = null;
            this.loadThemes();
        });
        STATE.on("leftTabChanged", (tabId) => {
            if (tabId === "tab-themes") {
                if (!this.allThemes) {
                    this.loadThemes();
                } else {
                    this.renderThemesList();
                }
            }
        });
        if (STATE.currentProjectId) {
            this.loadThemes();
        }
        STATE.on("videoFacesUpdated", (videoId) => {
            if (STATE.activeVideo && STATE.activeVideo.id === videoId) {
                this.renderVision(STATE.activeVisionFrames);
            }
        });
        
        
        if (this.btnCluster) this.btnCluster.addEventListener("click", () => this.runClustering());
         const btnTranscribeNow = document.getElementById("btn-transcribe-now");
        if (btnTranscribeNow) {
            btnTranscribeNow.addEventListener("click", async () => {
                if (!STATE.activeVideo) {
                    alert("Selecione um depoimento na Biblioteca para transcrever.");
                    return;
                }
                const filename = STATE.activeVideo.filename;
                try {
                    await CapIAuAPI.transcribeVideo(STATE.activeVideo.id);
                    if (window.logManager) {
                        window.logManager.log("ASR", `Solicitada transcrição para o clipe: ${filename}`, "ACTION");
                    }
                    alert("Transcrição do clipe iniciada! O progresso será exibido na aba de Tarefas.");
                } catch (err) {
                    if (window.logManager) {
                        window.logManager.log("ASR", `Falha ao iniciar transcrição do clipe ${filename}: ${err.message}`, "ERROR");
                    }
                    alert("Erro ao iniciar transcrição: " + err.message);
                }
            });
        }

        const btnRealignTranscript = document.getElementById("btn-realign-transcript");
        if (btnRealignTranscript) {
            btnRealignTranscript.addEventListener("click", (e) => {
                this.realignActiveTranscript({ triggerEl: e.currentTarget || btnRealignTranscript });
            });
        }
        
        const btnAnalyzeVisionNow = document.getElementById("btn-analyze-vision-now");
        if (btnAnalyzeVisionNow) {
            btnAnalyzeVisionNow.addEventListener("click", async () => {
                if (!STATE.activeVideo) {
                    alert("Selecione um vídeo na Biblioteca para analisar.");
                    return;
                }
                const filename = STATE.activeVideo.filename;
                try {
                    await CapIAuAPI.analyzeVideoVision(STATE.activeVideo.id);
                    if (window.logManager) {
                        window.logManager.log("VisãoIA", `Solicitada análise de visão para o clipe: ${filename}`, "ACTION");
                    }
                    alert("Análise visual do B-roll iniciada! O progresso será exibido na aba de Tarefas.");
                } catch (err) {
                    if (window.logManager) {
                        window.logManager.log("VisãoIA", `Falha ao iniciar análise de visão para o clipe ${filename}: ${err.message}`, "ERROR");
                    }
                    alert("Erro ao iniciar análise: " + err.message);
                }
            });
        }
        
        const btnReanalyzeBeatsClip = document.getElementById("btn-reanalyze-beats-clip");
        if (btnReanalyzeBeatsClip) {
            btnReanalyzeBeatsClip.addEventListener("click", async (e) => {
                const btn = e.currentTarget || btnReanalyzeBeatsClip;
                if (!STATE.activeVideo) {
                    if (window.showToast) window.showToast("Selecione um vídeo na Biblioteca para reanalisar.", "warning", btn);
                    return;
                }
                const filename = STATE.activeVideo.filename;
                const ok = await (window.showConfirmPopover || showConfirmPopover)({
                    targetEl: btn,
                    title: "Reanalisar Beats CLIP?",
                    message: `Reanalisar "${filename}" com CLIP na deriva dos beats?\nMais preciso em planos longos, porém mais lento na CPU. Substitui a análise atual deste clipe.`,
                    confirmText: "Reanalisar",
                    danger: false
                });
                if (!ok) return;
                try {
                    await CapIAuAPI.analyzeVideoVision(STATE.activeVideo.id, "clip");
                    if (window.logManager) {
                        window.logManager.log("VisãoIA", `Solicitada reanálise com beats CLIP para o clipe: ${filename}`, "ACTION");
                    }
                    alert("Reanálise com beats CLIP iniciada! O progresso será exibido na aba de Tarefas.");
                } catch (err) {
                    if (window.logManager) {
                        window.logManager.log("VisãoIA", `Falha ao iniciar reanálise com beats CLIP para ${filename}: ${err.message}`, "ERROR");
                    }
                    alert("Erro ao iniciar reanálise: " + err.message);
                }
            });
        }

        const btnAnalyzeVisionAll = document.getElementById("btn-analyze-vision-all");
        if (btnAnalyzeVisionAll) {
            btnAnalyzeVisionAll.addEventListener("click", async (e) => {
                const btn = e.currentTarget || btnAnalyzeVisionAll;
                const force = await (window.showConfirmModal || showConfirmModal)({
                    target: btn,
                    title: "Reanálise Completa em Lote",
                    message: "Deseja FORÇAR a reanálise de TODAS as mídias do projeto (incluindo as já analisadas)?\n\nClique em 'Confirmar' para reanalisar tudo de novo, ou 'Cancelar' para analisar apenas as novas/pendentes.",
                    confirmText: "Forçar Todas",
                    cancelText: "Apenas Pendentes",
                    danger: false
                });
                if (force) {
                    try {
                        await CapIAuAPI.analyzeAllVision(STATE.currentProjectId, true);
                        if (window.logManager) {
                            window.logManager.log("VisãoIA", "Disparada reanálise completa em lote (todas as mídias).", "ACTION");
                        }
                        alert("Reanálise completa em lote de IA disparada! Acompanhe o progresso na aba de tarefas.");
                    } catch (err) {
                        if (window.logManager) {
                            window.logManager.log("VisãoIA", `Falha ao disparar reanálise em lote: ${err.message}`, "ERROR");
                        }
                        alert("Erro ao disparar reanálise: " + err.message);
                    }
                } else {
                    const ok = await showConfirmModal({
                        title: "Análise de Visão IA",
                        message: "Disparar análise apenas para as novas mídias pendentes?",
                        confirmText: "Analisar Pendentes",
                        cancelText: "Cancelar",
                        danger: false,
                        target: this.btnAnalyzeVisionAll
                    });
                    if (ok) {
                        try {
                            await CapIAuAPI.analyzeAllVision(STATE.currentProjectId, false);
                            if (window.logManager) {
                                window.logManager.log("VisãoIA", "Disparada análise em lote (apenas pendentes).", "ACTION");
                            }
                            alert("Análise de mídias pendentes disparada! Acompanhe o progresso na aba de tarefas.");
                        } catch (err) {
                            if (window.logManager) {
                                window.logManager.log("VisãoIA", `Falha ao disparar análise em lote de pendentes: ${err.message}`, "ERROR");
                            }
                            alert("Erro ao disparar análise: " + err.message);
                        }
                    }
                }
            });
        }

        const btnLoteFotos = document.getElementById("btn-lote-fotos");
        if (btnLoteFotos) btnLoteFotos.addEventListener("click", () => this.loteDeFotos(btnLoteFotos));

        if (this.btnSaveTimeline) this.btnSaveTimeline.addEventListener("click", (e) => this.saveActiveTimeline(e.currentTarget || this.btnSaveTimeline));
        if (this.btnExportTimeline) {
            this.btnExportTimeline.addEventListener("click", () => this.exportTimeline());
        }
        if (this.btnImportTimeline) {
            this.btnImportTimeline.addEventListener("click", (e) => abrirImportacao(e.currentTarget));
        }

        // Diálogo de exportação: fechar, trocar formato e confirmar
        const btnFecharExport = document.getElementById("btn-close-export-modal");
        const btnCancelarExport = document.getElementById("btn-cancel-export");
        if (btnFecharExport) btnFecharExport.addEventListener("click", () => this.closeExportModal());
        if (btnCancelarExport) btnCancelarExport.addEventListener("click", () => this.closeExportModal());
        if (this.btnConfirmExport) this.btnConfirmExport.addEventListener("click", () => this.confirmExport());
        if (this.exportFormatChoice) this.exportFormatChoice.addEventListener("change", () => this.updateExportHint());
        if (this.exportModal) {
            // Clique fora do cartão fecha, igual aos outros modais
            this.exportModal.addEventListener("click", (ev) => {
                if (ev.target === this.exportModal) this.closeExportModal();
            });
        }

        if (this.btnScissors) {
            this.btnScissors.addEventListener("click", () => {
                STATE.activeScissorsMode = !STATE.activeScissorsMode;
            });
        }

        const selectAiPersona = document.getElementById("select-ai-persona");
        if (selectAiPersona) {
            selectAiPersona.addEventListener("change", () => this.onAiPersonaSelect());
        }

        // Botão ✨ Sugerir: análise de IA com o contexto atual da timeline
        const btnAiSuggest = document.getElementById("btn-ai-suggest");
        if (btnAiSuggest) {
            btnAiSuggest.addEventListener("click", () => {
                const selector = getActiveElement("select-ai-persona");
                const persona = selector && selector.value !== "none" ? selector.value : "diretora";
                this.runAiTimelineAnalysis(persona);
            });
        }

        // Botão de carregar timeline salva
        const btnLoadTimeline = document.getElementById("btn-load-timeline");
        if (btnLoadTimeline) {
            btnLoadTimeline.addEventListener("click", (e) => abrirPainelTimelines(e.currentTarget || btnLoadTimeline));
        }

        // ── Cabeçalhos dinâmicos das pistas ──
        const btnAddTextTrack = document.getElementById("btn-add-text-track");
        if (btnAddTextTrack) {
            btnAddTextTrack.addEventListener("click", async (e) => {
                const btn = e.currentTarget || btnAddTextTrack;
                const name = await (window.showPromptDialog || showPromptDialog)({
                    targetEl: btn,
                    title: "Nova Pista de Texto / Títulos",
                    message: "Digite o nome para a nova pista de texto e legendas:",
                    defaultValue: "Títulos & GCs",
                    confirmText: "Criar Pista"
                });
                if (name !== null) {
                    TIMELINE_STATE.addTextTrack(name.trim() || null);
                }
            });
        }

        const btnAddTrack = document.getElementById("btn-add-track");
        if (btnAddTrack) {
            btnAddTrack.addEventListener("click", async (e) => {
                const btn = e.currentTarget || btnAddTrack;
                const name = await (window.showPromptDialog || showPromptDialog)({
                    targetEl: btn,
                    title: "Nova Pista de Vídeo",
                    message: "Digite o nome para a nova pista de vídeo:",
                    defaultValue: "Nova Pista",
                    confirmText: "Criar Pista"
                });
                if (name !== null) {
                    TIMELINE_STATE.addVideoTrack(name.trim() || null);
                }
            });
        }

        const btnAddAudioTrack = document.getElementById("btn-add-audio-track");
        if (btnAddAudioTrack) {
            btnAddAudioTrack.addEventListener("click", async (e) => {
                const btn = e.currentTarget || btnAddAudioTrack;
                const name = await (window.showPromptDialog || showPromptDialog)({
                    targetEl: btn,
                    title: "Nova Pista de Áudio",
                    message: "Digite o nome para a nova pista de áudio:",
                    defaultValue: "Áudio Extra",
                    confirmText: "Criar Pista"
                });
                if (name !== null) {
                    TIMELINE_STATE.addAudioTrack(name.trim() || null);
                }
            });
        }

        // ── Altura vertical das pistas: slider global (0.5×–1.7×) ──
        const trackHeightSlider = document.getElementById("track-height-slider");
        if (trackHeightSlider) {
            trackHeightSlider.addEventListener("input", (e) => {
                TIMELINE_STATE.setTrackHeightScale(parseInt(e.target.value, 10) / 100);
            });
            trackHeightSlider.addEventListener("dblclick", () => {
                trackHeightSlider.value = 100;
                TIMELINE_STATE.setTrackHeightScale(1.0);
            });
        }

        // ── Zoom da régua da timeline: slider horizontal exponencial (0.02px/f – 80.0px/f) ──
        const timelineZoomSlider = document.getElementById("timeline-zoom-slider");
        if (timelineZoomSlider) {
            const SLIDER_MIN_Z = 0.02;
            const SLIDER_MAX_Z = 80.0;
            const sliderToZoom = (val) => {
                const ratio = Math.max(0, Math.min(100, Number(val) || 0)) / 100;
                return Math.round(SLIDER_MIN_Z * Math.pow(SLIDER_MAX_Z / SLIDER_MIN_Z, ratio) * 100) / 100;
            };
            const zoomToSlider = (z) => {
                const clamped = Math.max(SLIDER_MIN_Z, Math.min(SLIDER_MAX_Z, Number(z) || 0.5));
                return Math.round((Math.log(clamped / SLIDER_MIN_Z) / Math.log(SLIDER_MAX_Z / SLIDER_MIN_Z)) * 1000) / 10;
            };

            timelineZoomSlider.value = String(zoomToSlider(TIMELINE_STATE.zoom || 0.5));
            timelineZoomSlider.addEventListener("input", (e) => {
                const z = sliderToZoom(parseFloat(e.target.value));
                if (!isNaN(z) && z > 0) {
                    TIMELINE_STATE.setZoom(z);
                    if (this.timelineRenderer) this.timelineRenderer.requestRedraw();
                }
            });
            timelineZoomSlider.addEventListener("dblclick", () => {
                TIMELINE_STATE.setZoom(0.5);
                timelineZoomSlider.value = String(zoomToSlider(0.5));
                if (this.timelineRenderer) this.timelineRenderer.requestRedraw();
            });
            STATE.on("timelineZoomChanged", (newZoom) => {
                const zEl = getActiveElement("timeline-zoom-slider");
                if (zEl) {
                    const targetSliderVal = zoomToSlider(newZoom);
                    if (Math.abs(parseFloat(zEl.value) - targetSliderVal) > 0.5) {
                        zEl.value = String(targetSliderVal);
                    }
                }
                const fitBtn = getActiveElement("btn-timeline-zoom-fit");
                if (fitBtn) fitBtn.classList.toggle("active", Boolean(TIMELINE_STATE._isFitted));
            });
        }

        // ── Botão Ajustar Sequência na Tela (Zoom to Fit) ──
        const btnZoomFit = document.getElementById("btn-timeline-zoom-fit");
        if (btnZoomFit) {
            btnZoomFit.addEventListener("click", () => {
                const vw = this.timelineRenderer?.width || 1000;
                TIMELINE_STATE.zoomToFit(vw);
                if (this.timelineRenderer) this.timelineRenderer.requestRedraw();
            });
        }
        STATE.on("timelineZoomFitted", ({ isFitted }) => {
            const fitBtn = getActiveElement("btn-timeline-zoom-fit");
            if (fitBtn) fitBtn.classList.toggle("active", Boolean(isFitted));
        });

        // ── Undo / Redo da timeline ──
        const btnUndo = document.getElementById("btn-undo-timeline");
        const btnRedo = document.getElementById("btn-redo-timeline");
        if (btnUndo) btnUndo.addEventListener("click", () => TIMELINE_HISTORY.undo());
        if (btnRedo) btnRedo.addEventListener("click", () => TIMELINE_HISTORY.redo());
        STATE.on("timelineHistoryChanged", ({ canUndo, canRedo }) => {
            const u = getActiveElement("btn-undo-timeline");
            const r = getActiveElement("btn-redo-timeline");
            if (u) u.style.opacity = canUndo ? "1" : "0.4";
            if (r) r.style.opacity = canRedo ? "1" : "0.4";
        });

        // ── Marcadores da Timeline (Botão e Modal) ──
        const btnAddMarker = document.getElementById("btn-add-marker");
        if (btnAddMarker) {
            btnAddMarker.addEventListener("click", () => {
                const marker = TIMELINE_STATE.addMarker({ frame: TIMELINE_STATE.playheadFrame });
                if (this.interaction) {
                    this.interaction.openMarkerEditModal(marker);
                }
            });
        }

        const modalEditMarker = document.getElementById("modal-edit-marker");
        if (modalEditMarker) {
            const btnCloseModal = document.getElementById("btn-close-marker-modal");
            const btnSaveModal = document.getElementById("btn-marker-save");
            const btnDeleteModal = document.getElementById("btn-delete-marker");
            const inputLabel = document.getElementById("marker-edit-label");
            const inputComment = document.getElementById("marker-edit-comment");
            const colorPicker = document.getElementById("marker-color-picker");
            const colorSwatches = modalEditMarker.querySelectorAll(".marker-color-swatch");
            const iconEl = document.getElementById("marker-edit-icon");

            const closeModal = () => {
                modalEditMarker.style.display = "none";
            };

            const typeBtns = modalEditMarker.querySelectorAll(".marker-type-btn");
            typeBtns.forEach(btn => {
                btn.addEventListener("click", () => {
                    typeBtns.forEach(b => {
                        b.classList.remove("active");
                        b.style.background = "transparent";
                        b.style.color = "var(--text-secondary)";
                        b.style.fontWeight = "500";
                    });
                    btn.classList.add("active");
                    btn.style.background = "var(--accent)";
                    btn.style.color = "#000";
                    btn.style.fontWeight = "700";
                    modalEditMarker.dataset.userChoice = btn.dataset.type;
                });
            });

            const saveMarker = () => {
                const markerId = modalEditMarker.dataset.markerId;
                if (!markerId) return closeModal();

                const selectedSwatch = modalEditMarker.querySelector(".marker-color-swatch.selected");
                const color = selectedSwatch ? selectedSwatch.dataset.color : "#06b6d4";
                const label = inputLabel ? inputLabel.value.trim() : "";
                const comment = inputComment ? inputComment.value.trim() : "";

                const marker = TIMELINE_STATE.getMarker(markerId);
                const userChoice = modalEditMarker.dataset.userChoice || "";

                let clipId = marker ? marker.clipId : null;
                let offsetFrame = marker ? marker.offsetFrame : null;

                if (userChoice === "ruler") {
                    clipId = null;
                    offsetFrame = null;
                } else {
                    const cuts = STATE.activeTimelineCuts || [];
                    const fps = TIMELINE_STATE.fps || 24;
                    const curFrame = marker ? marker.frame : TIMELINE_STATE.playheadFrame;
                    let cutUnder = clipId ? cuts.find(c => String(c.id) === String(clipId)) : null;
                    if (!cutUnder) {
                        const videoCuts = cuts.filter(c => c.type !== "audio" && (!c.track || !String(c.track).toLowerCase().startsWith("a")));
                        const searchCuts = videoCuts.length > 0 ? videoCuts : cuts;
                        cutUnder = searchCuts.find(c => {
                            const start = c.timelineStartFrame !== undefined ? c.timelineStartFrame : Math.round((c.timeline_start || 0) * fps);
                            const inF = c.inFrame !== undefined ? c.inFrame : Math.round((c.in || 0) * fps);
                            const outF = c.outFrame !== undefined ? c.outFrame : Math.round((c.out || 0) * fps);
                            const dur = Math.max(1, outF - inF);
                            return curFrame >= start && curFrame <= start + dur;
                        });
                    }
                    if (cutUnder) {
                        const start = cutUnder.timelineStartFrame !== undefined ? cutUnder.timelineStartFrame : Math.round((cutUnder.timeline_start || 0) * fps);
                        clipId = cutUnder.id;
                        offsetFrame = Math.max(0, Math.round(curFrame - start));
                    }
                }

                TIMELINE_STATE.updateMarker(markerId, { label, color, comment, clipId, offsetFrame });
                closeModal();
            };

            if (btnCloseModal) btnCloseModal.addEventListener("click", closeModal);

            // Seleção de cores
            colorSwatches.forEach(swatch => {
                swatch.addEventListener("click", () => {
                    colorSwatches.forEach(s => s.classList.remove("selected"));
                    swatch.classList.add("selected");
                    if (iconEl && swatch.dataset.color) {
                        iconEl.style.color = swatch.dataset.color;
                    }
                });
            });

            // Salvar marcador
            if (btnSaveModal) {
                btnSaveModal.addEventListener("click", saveMarker);
            }

            // Excluir marcador
            if (btnDeleteModal) {
                btnDeleteModal.addEventListener("click", () => {
                    const markerId = modalEditMarker.dataset.markerId;
                    if (markerId) {
                        TIMELINE_STATE.removeMarker(markerId);
                    }
                    closeModal();
                });
            }

            // Teclas nos inputs (Enter salva, Escape fecha, Ctrl+Z desfaz se inalterado)
            const handleInputKey = (e) => {
                if (e.key === "Enter") {
                    e.preventDefault();
                    saveMarker();
                } else if (e.key === "Escape") {
                    e.preventDefault();
                    closeModal();
                } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !e.shiftKey) {
                    const initialLabel = modalEditMarker.dataset.initialLabel || "";
                    const initialComment = modalEditMarker.dataset.initialComment || "";
                    if (inputLabel.value === initialLabel && inputComment.value === initialComment) {
                        e.preventDefault();
                        closeModal();
                        TIMELINE_HISTORY.undo();
                    }
                } else if (((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") || ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "z")) {
                    const initialLabel = modalEditMarker.dataset.initialLabel || "";
                    const initialComment = modalEditMarker.dataset.initialComment || "";
                    if (inputLabel.value === initialLabel && inputComment.value === initialComment) {
                        e.preventDefault();
                        closeModal();
                        TIMELINE_HISTORY.redo();
                    }
                }
            };

            if (inputLabel) inputLabel.addEventListener("keydown", handleInputKey);
            if (inputComment) inputComment.addEventListener("keydown", handleInputKey);

            // Fechar e salvar ao clicar fora do modal de edição de marcador
            document.addEventListener("mousedown", (e) => {
                if (modalEditMarker.style.display !== "none") {
                    if (!modalEditMarker.contains(e.target) && !e.target.closest("#btn-add-marker")) {
                        saveMarker();
                    }
                }
            });

            // Fechar modal caso o marcador seja removido por histórico (Undo/Redo)
            STATE.on("timelineRestored", () => {
                if (modalEditMarker.style.display !== "none") {
                    const markerId = modalEditMarker.dataset.markerId;
                    if (!markerId || !TIMELINE_STATE.getMarker(markerId)) {
                        modalEditMarker.style.display = "none";
                    }
                }
            });

            // Navegação de cor via setas no colorPicker
            if (colorPicker) {
                colorPicker.addEventListener("keydown", (e) => {
                    const swatches = Array.from(colorSwatches);
                    const currentIndex = swatches.findIndex(s => s.classList.contains("selected"));

                    if (e.key === "ArrowRight" || e.key === "ArrowDown") {
                        e.preventDefault();
                        const nextIndex = (currentIndex + 1) % swatches.length;
                        swatches[nextIndex].click();
                    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
                        e.preventDefault();
                        const prevIndex = (currentIndex - 1 + swatches.length) % swatches.length;
                        swatches[prevIndex].click();
                    } else if (e.key === "Enter") {
                        e.preventDefault();
                        saveMarker();
                    } else if (e.key === "Escape") {
                        e.preventDefault();
                        closeModal();
                    }
                });
            }
        }

        STATE.on("timelineTracksChanged", () => {
            const slider = getActiveElement("track-height-slider");
            if (slider && document.activeElement !== slider) {
                slider.value = Math.round((TIMELINE_STATE.trackHeightScale || 1.0) * 100);
            }
            TIMELINE_STATE.clampScrollTop();
            this.renderTrackHeaders();
        });
        STATE.on("timelineVScrollChanged", () => this.syncTrackHeadersScroll());
        this.renderTrackHeaders();

        // Inicializa o Sistema de Keymap & Perfis NLE
        this.initKeymapManager();

        // Foco do teclado para o player Program ao clicar em qualquer parte do painel da timeline
        const timelinePanel = document.getElementById("timeline-panel");
        if (timelinePanel) {
            timelinePanel.addEventListener("click", () => {
                window.activeFocusedPlayer = "program";
                console.log("[Player] Foco do teclado definido para PROGRAM (via timeline-panel)");
            });
        }

        // Inicializa gaveta do assistente e propriedades do inspetor
        this.initSpeechAssistant();

        // Toggles da aba Tarefas (miniaturas e modo compacto), persistidos em localStorage
        const btnThumbs = document.getElementById("btn-tasks-toggle-thumbs");
        if (btnThumbs) {
            btnThumbs.classList.toggle("toggle-on", this.tasksShowThumbs);
            btnThumbs.addEventListener("click", () => {
                this.tasksShowThumbs = !this.tasksShowThumbs;
                localStorage.setItem("tasks-show-thumbs", this.tasksShowThumbs ? "true" : "false");
                btnThumbs.classList.toggle("toggle-on", this.tasksShowThumbs);
                this.renderTasks(this._lastTasks || {});
            });
        }
        const btnCompact = document.getElementById("btn-tasks-toggle-compact");
        if (btnCompact) {
            btnCompact.classList.toggle("toggle-on", this.tasksCompact);
            btnCompact.addEventListener("click", () => {
                this.tasksCompact = !this.tasksCompact;
                localStorage.setItem("tasks-compact", this.tasksCompact ? "true" : "false");
                btnCompact.classList.toggle("toggle-on", this.tasksCompact);
                this.renderTasks(this._lastTasks || {});
            });
        }

        // Cancelar todas as miniaturas
        const btnCancelAll = document.getElementById("btn-tasks-cancel-all-thumbs");
        if (btnCancelAll) {
            btnCancelAll.addEventListener("click", async () => {
                const taskKeys = Object.keys(this._lastTasks || {});
                let count = 0;
                for (const key of taskKeys) {
                    if (key.startsWith("thumbs-")) {
                        const videoId = Number(key.split("thumbs-")[1]);
                        try {
                            await CapIAuAPI.cancelThumbnails(videoId);
                            count++;
                        } catch (e) {}
                    }
                }
                if (count > 0) {
                    if (window.showToast) window.showToast(`Canceladas ${count} gerações de miniaturas.`, "info");
                } else {
                    if (window.showToast) window.showToast("Nenhuma geração de miniaturas em andamento.", "info");
                }
                if (window.logManager) {
                    window.logManager.log("Tasks", `Canceladas todas as ${count} gerações de miniaturas`, "INFO");
                }
                await this.refreshTasks();
            });
        }

        // Reativar todas as miniaturas
        const btnResumeAll = document.getElementById("btn-tasks-resume-all-thumbs");
        if (btnResumeAll) {
            btnResumeAll.addEventListener("click", async () => {
                const videoIds = new Set();
                (STATE.activeTimelineCuts || []).forEach(c => {
                    if (c.video_id) videoIds.add(Number(c.video_id));
                });
                Object.keys(this._lastTasks || {}).forEach(key => {
                    if (key.startsWith("thumbs-")) {
                        videoIds.add(Number(key.split("thumbs-")[1]));
                    }
                });
                if (videoIds.size === 0 && STATE.allVideos) {
                    STATE.allVideos.forEach(v => videoIds.add(v.id));
                }

                let count = 0;
                for (const videoId of videoIds) {
                    try {
                        await CapIAuAPI.resumeThumbnails(videoId);
                        count++;
                    } catch (e) {}
                }
                if (count > 0) {
                    if (window.showToast) window.showToast(`Iniciadas miniaturas para ${count} vídeo(s).`, "info");
                } else {
                    if (window.showToast) window.showToast("Nenhum vídeo encontrado para gerar miniaturas.", "info");
                }
                if (window.logManager) {
                    window.logManager.log("Tasks", `Reativadas miniaturas para ${count} vídeos`, "INFO");
                }
                await this.refreshTasks();
            });
        }

        // Inicia pooling de progresso de tarefas a cada 2.5 segundos
        this.startTasksProgressLoop();
    }

    /** Lote de fotos no Google: sem lote aberto, oferece enviar; com lote, mostra o estado ou aplica. */
    async loteDeFotos(btn) {
        const projeto = STATE.currentProjectId;
        const avisar = (msg, tipo = "info") => {
            if (window.logManager) window.logManager.log("VisãoIA", msg, tipo === "error" ? "ERROR" : "ACTION");
            if (window.showToast) window.showToast(msg, tipo, btn);
            else alert(msg);
        };
        const motivo = (err) => {
            try { return JSON.parse(err.message).detail || err.message; } catch (_) { return err.message || String(err); }
        };
        const perguntar = (title, message, confirmText, cancelText = "Cancelar") =>
            showConfirmModal({ title, message, confirmText, cancelText, danger: false, target: btn });
        btn.disabled = true;
        try {
            const { lote, previa } = await CapIAuAPI.loteFotos(projeto);
            if (lote && !["enviado", "aplicando"].includes(lote.estado)) {
                avisar(`O lote de ${lote.criado} não terminou no Google (${lote.estado}). As fotos ficaram como estavam; você já pode enviar outro.`, "warning");
                return;
            }
            if (lote && !lote.pronto) {
                avisar(`Lote de ${lote.fotos} foto(s) enviado em ${lote.criado}: o Google ainda está processando. Pode fechar o Talho.`);
                return;
            }
            if (lote) {
                const falta = lote.pedidos - lote.aplicados;
                if (!await perguntar("Lote de fotos pronto",
                    `O Google terminou o lote de ${lote.fotos} foto(s).\n\nAplicar agora as ${falta} resposta(s) que faltam?\n\n` +
                    "A busca semântica fica indisponível enquanto as respostas são gravadas e volta sozinha.", "Aplicar", "Depois")) return;
                await CapIAuAPI.loteFotos(projeto, "aplicar");
                avisar("Aplicando o lote de fotos. Acompanhe na aba de tarefas.", "success");
                return;
            }
            let dados = previa;
            let force = false;
            if (!dados.count) {
                force = true;
                dados = (await CapIAuAPI.loteFotos(projeto, "", true)).previa;
                if (!dados.count) { avisar("Este projeto não tem fotos."); return; }
            }
            const custo = dados.custo_maximo_usd == null ? "não calculado para este modelo" : `até US$ ${Number(dados.custo_maximo_usd).toFixed(2)}`;
            const alvo = force
                ? `Todas as ${dados.count} foto(s) já foram analisadas. Refazer todas, trocando descrição, categoria e tags?`
                : `Enviar ${dados.count} foto(s) pendente(s) ao Google?`;
            if (!await perguntar("Fotos em lote",
                `${alvo}\n\nModelo: ${dados.modelo}\nCusto estimado: ${custo} (metade do preço normal)\n\n` +
                "A resposta chega em até 24 h, em geral bem antes, e você pode fechar o Talho. " +
                "Nada muda nas fotos até você aplicar o resultado.", force ? "Refazer Todas" : "Enviar")) return;
            await CapIAuAPI.loteFotos(projeto, "enviar", force);
            avisar("Montando e enviando o lote de fotos. Acompanhe na aba de tarefas.", "success");
        } catch (err) {
            avisar(motivo(err), "error");
        } finally {
            btn.disabled = false;
        }
    }

    async onVideoChanged(video) {
        const scrollFeed = document.getElementById("transcript-feed-scroll") || this.transcriptContainer;
        if (!video) {
            scrollFeed.innerHTML = `<div class="empty-state-text">Nenhum depoimento selecionado.</div>`;
            this.visionContainer.innerHTML = `<div class="empty-state-text">Nenhum B-roll selecionado.</div>`;
            return;
        }

        // Reseta scissors mode
        STATE.activeScissorsMode = false;

        // Carrega a transcrição; B-roll também pode ter fala (conversa de set)
        const depoimento = video.video_type === "interview" || video.status === "transcribed";
        scrollFeed.innerHTML = `<div class="loading-state-text">Carregando transcrição...</div>`;
        try {
            const data = await CapIAuAPI.fetchTranscript(video.id);
            if (STATE.activeVideo?.id !== video.id) return; // já abriram outro vídeo
            STATE.activeTranscriptWords = data.words || [];
            STATE.activeTranscript = data.dialogues || [];
            STATE.activeTranscriptVideoId = video.id;
            if (!depoimento && !STATE.activeTranscript.length) {
                mostrarSemFala(scrollFeed, video, pedirTranscricao);
            }
        } catch (e) {
            scrollFeed.innerHTML = `<div class="empty-state-text">Erro ao obter transcrição. Certifique-se de iniciar o ASR.</div>`;
        }

        // Se for B-roll, carrega frames
        if (video.video_type === "broll" || video.status === "analyzed") {
            this.visionContainer.innerHTML = `<div class="loading-state-text">Carregando frames de visão...</div>`;
            try {
                const data = await CapIAuAPI.fetchVideoVision(video.id, STATE.currentProjectId);
                STATE.activeVisionFrames = data.frames || [];
            } catch (e) {
                this.visionContainer.innerHTML = `<div class="empty-state-text">Sem descrições de frames indexadas para esse clipe.</div>`;
            }
        } else {
            this.visionContainer.innerHTML = `<div class="empty-state-text">Mídia classificada como depoimento. Use a aba "Transcrição" ao lado.</div>`;
        }
    }

    createBubbleDOM(d, idx, dialogues) {
        const bubble = document.createElement("div");
        bubble.className = "transcript-bubble fala-linha";
        bubble.setAttribute("data-dialogue-index", idx);
        
        // Determina as palavras do bloco
        let bubbleWords = [];
        if (STATE.activeTranscriptWords && STATE.activeTranscriptWords.length > 0) {
            bubbleWords = STATE.activeTranscriptWords.filter(w => w.start_time >= d.start_time && w.start_time <= d.end_time);
        }
        
        if (bubbleWords.length === 0) {
            const words = d.text.split(" ");
            const duration = d.end_time - d.start_time;
            const wordDur = duration / Math.max(1, words.length);
            bubbleWords = words.map((w, i) => ({
                word: w,
                start_time: d.start_time + i * wordDur,
                end_time: d.start_time + (i + 1) * wordDur
            }));
        }
        
        // Uma linha por fala: tempo | falante e texto | ações. No painel estreito o nome corre junto
        // do texto; no largo ganha coluna própria (styles.css, "Falas da aba Falas").
        const timeSpan = document.createElement("span");
        timeSpan.className = "bubble-time";
        timeSpan.textContent = tempoCurto(formatTimecode(d.start_time));

        const falaDiv = document.createElement("div");
        falaDiv.className = "bubble-fala";

        const speakerSpan = document.createElement("span");
        speakerSpan.className = "speaker-name";
        speakerSpan.textContent = d.speaker_id;
        speakerSpan.title = `${d.speaker_id}: inspecionar ou renomear falante`;
        speakerSpan.addEventListener("click", (e) => {
            e.stopPropagation();
            this.openBubbleInspector(d, bubble);
        });

        const acoesDiv = document.createElement("div");
        acoesDiv.className = "bubble-acoes";

        const inspectBtn = document.createElement("button");
        inspectBtn.className = "btn-card-action inspect-btn";
        inspectBtn.innerHTML = '<i class="fa-solid fa-magnifying-glass"></i>';
        inspectBtn.title = "Ajustar / Inspecionar Falas";
        inspectBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            this.openBubbleInspector(d, bubble);
        });

        // Botão de tesoura individual para divisão de bloco
        const splitBtn = document.createElement("button");
        splitBtn.className = "btn-card-action split-btn";
        splitBtn.innerHTML = '<i class="fa-solid fa-scissors"></i>';
        splitBtn.title = "Dividir falas (Tesoura)";

        // Botão de inserção direta na timeline (Text-based editing)
        const insertBtn = document.createElement("button");
        insertBtn.className = "btn-card-action insert-timeline-btn";
        insertBtn.innerHTML = '<i class="fa-solid fa-file-import"></i>';
        insertBtn.setAttribute("aria-label", "Inserir fala na timeline");
        const savedInsertMode = getSavedSpeechInsertMode();
        insertBtn.setAttribute("data-mode", savedInsertMode);
        insertBtn.setAttribute("data-tooltip", this._getSpeechInsertTooltip(savedInsertMode));
        insertBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            if (STATE.activeVideo) {
                const isSecondary = bubble.getAttribute("data-speaker-order") === "2" || bubble.getAttribute("data-audio-track") === "A2";
                const targetTrack = isSecondary ? "A2" : "A1";
                this._executarInsercaoFala({
                    videoId: STATE.activeVideo.id,
                    inSec: d.start_time,
                    outSec: d.end_time,
                    speakerId: d.speaker_id,
                    isSecondary,
                    isConcurrent: bubble.classList.contains("overlap-bubble") || isSecondary,
                    audioTrackId: targetTrack
                });
            }
        });

        acoesDiv.append(inspectBtn, splitBtn, insertBtn);

        const textDiv = document.createElement("div");
        textDiv.className = "bubble-text";
        
        let selectedWordForSplit = null;
        
        bubbleWords.forEach((w, wIdx) => {
            const span = document.createElement("span");
            span.className = "word-span";
            span.setAttribute("data-start", w.start_time);
            span.setAttribute("data-end", w.end_time);
            span.textContent = w.word;
            
            span.addEventListener("click", (e) => {
                if (bubble.classList.contains("scissors-active")) {
                    e.stopPropagation();
                    bubble.querySelectorAll(".word-span.to-split").forEach(el => el.classList.remove("to-split"));
                    span.classList.add("to-split");
                    selectedWordForSplit = w;
                    splitBtn.style.color = "var(--color-rose)";
                } else {
                    e.stopPropagation();
                    const player = document.getElementById("source-video");
                    if (player) {
                        player.currentTime = w.start_time;
                        player.play();
                    }
                }
            });
            
            span.addEventListener("contextmenu", (e) => {
                e.preventDefault();
                e.stopPropagation();
                this.showCustomContextMenu(e.clientX, e.clientY, w, d, bubble);
            });
            
            if (wIdx > 0) {
                const nextWord = w.word;
                if (![".", ",", "!", "?", ";", ":"].includes(nextWord)) {
                    textDiv.appendChild(document.createTextNode(" "));
                }
            }
            textDiv.appendChild(span);
        });
        
        falaDiv.append(speakerSpan, " ", textDiv);
        bubble.append(timeSpan, falaDiv, acoesDiv);
        
        // Lógica de toggle/execução do modo tesoura
        splitBtn.addEventListener("click", async (e) => {
            e.stopPropagation();
            if (!bubble.classList.contains("scissors-active")) {
                document.querySelectorAll(".transcript-bubble.scissors-active").forEach(el => {
                    el.classList.remove("scissors-active");
                    const bBtn = el.querySelector(".split-btn");
                    if (bBtn) bBtn.style.color = "";
                });
                
                bubble.classList.add("scissors-active");
                splitBtn.style.color = "var(--accent)";
                STATE.emit("statusChanged", { text: "Clique em uma palavra do balão para selecionar o ponto de divisão.", active: true });
            } else {
                if (selectedWordForSplit) {
                    const divisao = await pedirDivisaoDeFala({
                        title: "Dividir Fala",
                        message: "Digite o ID/Nome do novo falante:",
                        defaultValue: d.speaker_id + "_2",
                        targetEl: splitBtn
                    });
                    if (divisao) {
                        try {
                            await CapIAuAPI.splitTranscript(STATE.activeVideo.id, selectedWordForSplit.start_time, divisao.falante, divisao.aplicarSeguintes);
                            this.onVideoChanged(STATE.activeVideo);
                        } catch (err) {
                            alert(`Falha ao dividir transcrição: ${extractApiErrorDetail(err)}`);
                        }
                    }
                } else {
                    alert("Selecione uma palavra clicando nela primeiro!");
                }
                bubble.classList.remove("scissors-active");
                splitBtn.style.color = "";
                bubble.querySelectorAll(".word-span.to-split").forEach(el => el.classList.remove("to-split"));
            }
        });
        
        bubble.addEventListener("click", () => {
            const player = document.getElementById("source-video");
            if (player) {
                player.currentTime = d.start_time;
                player.play();
            }
        });

        // Botão direito em QUALQUER parte do balão abre o menu (não só nas palavras).
        // Os word-spans usam stopPropagation, então este fallback só dispara no espaço
        // entre palavras, no padding e na área do falante — corrige o "às vezes não abre".
        bubble.addEventListener("contextmenu", (e) => {
            e.preventDefault();
            const fallbackWord = bubbleWords[0] || { start_time: d.start_time, end_time: d.end_time, word: "" };
            this.showCustomContextMenu(e.clientX, e.clientY, fallbackWord, d, bubble);
        });

        bubble.addEventListener("dblclick", (e) => {
            if (e.target && e.target.closest && e.target.closest("button")) return;
            e.stopPropagation();
            if (STATE.activeVideo) {
                const isSecondary = bubble.getAttribute("data-speaker-order") === "2" || bubble.getAttribute("data-audio-track") === "A2";
                const targetTrack = isSecondary ? "A2" : "A1";
                this._executarInsercaoFala({
                    videoId: STATE.activeVideo.id,
                    inSec: d.start_time,
                    outSec: d.end_time,
                    speakerId: d.speaker_id,
                    isSecondary,
                    isConcurrent: bubble.classList.contains("overlap-bubble") || isSecondary,
                    audioTrackId: targetTrack
                });
            }
        });
        
        return bubble;
    }

    renderTranscript(dialogues) {
        this.activeDialogues = dialogues;
        const scrollFeed = document.getElementById("transcript-feed-scroll");
        if (!scrollFeed) return;
        // Depois de uma decisão no Vocabulário a faixa fica onde está: ela mesma se redesenha
        // (e pode estar propondo uma regra); só as falas são refeitas.
        const faixaMantida = this._manterVocabulario ? document.getElementById("transcript-vocabulario-bar") : null;
        scrollFeed.innerHTML = "";
        if (faixaMantida) {
            scrollFeed.appendChild(faixaMantida);
        } else if (STATE.activeVideo?.id && typeof renderVocabularioBar === "function") {
            const vocabSlot = document.createElement("div");
            const videoDaFaixa = STATE.activeVideo.id;
            vocabSlot.id = "transcript-vocabulario-bar";
            scrollFeed.appendChild(vocabSlot);
            renderVocabularioBar(vocabSlot, STATE.activeVideo.id, {
                projectId: STATE.currentProjectId,
                onMutated: () => this._recarregarFalas(videoDaFaixa)
            });
        }

        const btnLado = document.getElementById("btn-falas-lado-a-lado");
        if (btnLado) btnLado.hidden = !dialogues.some((d, i) => i > 0 && d.start_time < dialogues[i - 1].end_time);
        
        if (dialogues.length === 0) {
            mostrarSemFala(scrollFeed, STATE.activeVideo, pedirTranscricao);
            return;
        }

        const groups = [];
        let currentGroup = [];
        
        dialogues.forEach((d, idx) => {
            if (idx === 0) {
                currentGroup.push({ dialogue: d, originalIndex: idx });
            } else {
                const prev = dialogues[idx - 1];
                if (d.start_time < prev.end_time) {
                    currentGroup.push({ dialogue: d, originalIndex: idx });
                } else {
                    groups.push(currentGroup);
                    currentGroup = [{ dialogue: d, originalIndex: idx }];
                }
            }
        });
        if (currentGroup.length > 0) {
            groups.push(currentGroup);
        }
        
        groups.forEach(group => {
            if (group.length === 1) {
                const item = group[0];
                const bubble = this.createBubbleDOM(item.dialogue, item.originalIndex, dialogues);
                bubble.setAttribute("data-audio-track", "A1");
                scrollFeed.appendChild(bubble);
            } else {
                const overlapContainer = document.createElement("div");
                overlapContainer.className = "overlap-row";
                
                group.forEach((item, itemIdx) => {
                    const bubble = this.createBubbleDOM(item.dialogue, item.originalIndex, dialogues);
                    bubble.classList.add("overlap-bubble");
                    bubble.setAttribute("data-is-concurrent", "true");
                    bubble.setAttribute("data-speaker-order", (itemIdx + 1).toString());
                    bubble.setAttribute("data-audio-track", itemIdx === 0 ? "A1" : "A2");

                    const speakerSpan = bubble.querySelector(".speaker-name");
                    if (speakerSpan) {
                        const trackBadge = document.createElement("span");
                        trackBadge.className = "track-badge";
                        trackBadge.textContent = itemIdx === 0 ? "A1" : "A2";
                        trackBadge.title = itemIdx === 0 ? "Entra na pista A1" : "Fala simultânea: entra na pista A2";
                        speakerSpan.appendChild(trackBadge);
                    }
                    overlapContainer.appendChild(bubble);
                });
                
                scrollFeed.appendChild(overlapContainer);
            }
        });
        
        // Sempre fecha o inspetor quando carrega novo vídeo (exceto atualização in-place pós-realinhamento)
        if (!this._preserveInspectorOnNextRender) {
            this.closeBubbleInspector();
        }
        
        // Busca pistas globais em background se a gaveta não estiver colapsada
        if (this.assistantDrawer && !this.assistantDrawer.classList.contains("collapsed")) {
            this.loadDiarizationClues();
        }
    }

    /** Relê as falas do vídeo aberto e refaz a lista no lugar, sem perder a rolagem nem a faixa do Vocabulário. */
    async _recarregarFalas(videoId) {
        let fresco;
        try {
            fresco = await CapIAuAPI.fetchTranscript(videoId);
        } catch (_) {
            return; // a decisão já foi gravada; a lista antiga continua à vista
        }
        if (STATE.activeVideo?.id !== videoId) return;
        const feed = document.getElementById("transcript-feed-scroll");
        const rolagem = feed ? feed.scrollTop : 0;
        STATE.activeTranscriptWords = fresco.words || [];
        STATE.activeTranscriptVideoId = videoId;
        this._manterVocabulario = true;
        this._preserveInspectorOnNextRender = true;
        try {
            STATE.activeTranscript = fresco.dialogues || [];
        } finally {
            this._manterVocabulario = false;
            this._preserveInspectorOnNextRender = false;
        }
        if (feed) feed.scrollTop = rolagem;
        await window.libraryInstance?.refreshInspectorDialogue?.(videoId);
    }

    /** Falas simultâneas: uma embaixo da outra (padrão) ou lado a lado, A1 à esquerda e A2 à direita. */
    initFalasLadoALado() {
        const feed = document.getElementById("transcript-feed-scroll");
        const btn = document.getElementById("btn-falas-lado-a-lado");
        if (!feed || !btn) return;
        const aplicar = (lado) => {
            feed.classList.toggle("falas-lado-a-lado", lado);
            btn.classList.toggle("toggle-on", lado);
            btn.setAttribute("aria-pressed", String(lado));
        };
        aplicar(localStorage.getItem("capiau_falas_lado_a_lado") === "1");
        btn.addEventListener("click", () => {
            const lado = !feed.classList.contains("falas-lado-a-lado");
            localStorage.setItem("capiau_falas_lado_a_lado", lado ? "1" : "0");
            aplicar(lado);
        });
    }

    _getSpeechInsertTooltip(mode = getSavedSpeechInsertMode()) {
        const labels = {
            ripple: "Na agulha (empurrar)",
            overwrite: "Na agulha (sobrescrever)",
            end: "No fim"
        };
        const label = labels[mode] || labels.ripple;
        return `Inserir fala: ${label}. Botão direito para escolher modo`;
    }

    _syncSpeechInsertModeUI(activeMode = getSavedSpeechInsertMode()) {
        if (typeof document === "undefined") return;
        const docs = new Set([document]);
        if (this.transcriptContainer?.ownerDocument) docs.add(this.transcriptContainer.ownerDocument);
        const tooltip = this._getSpeechInsertTooltip(activeMode);

        for (const doc of docs) {
            if (!doc || typeof doc.querySelectorAll !== "function") continue;
            doc.querySelectorAll("#transcript-selection-hud button[data-mode]").forEach((btn) => {
                btn.classList.toggle("active-default", btn.getAttribute("data-mode") === activeMode);
            });
            doc.querySelectorAll(".insert-timeline-btn").forEach((btn) => {
                btn.setAttribute("data-mode", activeMode);
                btn.setAttribute("data-tooltip", tooltip);
                btn.removeAttribute("title");
            });
        }
    }

    _executarInsercaoFala({
        videoId,
        inSec,
        outSec,
        speakerId = "Locutor",
        isSecondary = false,
        isConcurrent = false,
        audioTrackId = null,
        mode = null,
        triggerLabel = null
    } = {}) {
        const vid = (videoId !== undefined && videoId !== null) ? videoId : STATE.activeVideo?.id;
        if (vid === undefined || vid === null) return null;

        const hasExplicitMode = typeof mode === "string" && SPEECH_INSERT_MODES.includes(mode);
        const modeUsado = hasExplicitMode ? setSavedSpeechInsertMode(mode) : getSavedSpeechInsertMode();
        const targetTrack = audioTrackId || (isSecondary ? "A2" : "A1");

        let createdCut = null;
        if (typeof TIMELINE_STATE.insertSpeechCut === "function") {
            createdCut = TIMELINE_STATE.insertSpeechCut(vid, inSec, outSec, {
                speakerId,
                isSecondary: !!isSecondary,
                isConcurrent: !!isConcurrent || !!isSecondary,
                audioTrackId: targetTrack,
                mode: modeUsado
            });
        } else {
            createdCut = TIMELINE_STATE.addCut(vid, inSec, outSec, null, null, {
                audioTrackId: targetTrack
            });
        }

        this._syncSpeechInsertModeUI(modeUsado);
        if (!createdCut) return null;

        const modeMessages = {
            ripple: "Fala inserida na agulha (empurrando)",
            overwrite: "Fala sobrescrita na agulha",
            end: "Fala anexada no fim da pista"
        };
        const baseMsg = modeMessages[modeUsado] || modeMessages.ripple;
        const detalhe = triggerLabel
            ? `${triggerLabel} [Pista ${targetTrack}] (${formatTimecode(inSec)} - ${formatTimecode(outSec)})`
            : `${speakerId || "Locutor"} [Pista ${targetTrack}] (${formatTimecode(inSec)} - ${formatTimecode(outSec)})`;
        const msg = `${baseMsg} — ${detalhe}`;

        STATE.emit("statusChanged", { text: msg, active: true });
        if (typeof window !== "undefined" && typeof window.showToast === "function") {
            window.showToast(msg, "success");
        }
        return createdCut;
    }

    /**
     * Inicializa a seleção contínua de palavras (.word-span) na transcrição (Text-Based Editing),
     * exibindo a barra de ação rápida flutuante (HUD) para inserção cirúrgica na timeline.
     */
    initTranscriptTextSelection() {
        if (typeof document === "undefined") return;
        
        const scrollFeed = document.getElementById("transcript-feed-scroll") || this.transcriptContainer;
        if (!scrollFeed) return;

        // Container flutuante (HUD) desacoplado no body
        let hud = document.getElementById("transcript-selection-hud");
        if (!hud && document.body) {
            hud = document.createElement("div");
            hud.id = "transcript-selection-hud";
            hud.className = "transcript-selection-hud";
            hud.innerHTML = `
                <span class="hud-info">0.0s</span>
                <span class="hud-track-badge">A1</span>
                <div class="hud-insert-actions">
                    <button type="button" class="hud-insert-btn btn-insert-selection" data-mode="ripple" data-tooltip="Inserir na agulha (empurrar / Ripple com Sync Lock)">
                        <i class="fa-solid fa-file-import"></i>
                        <span>Na agulha</span>
                    </button>
                    <button type="button" class="hud-insert-btn btn-insert-selection-overwrite" data-mode="overwrite" data-tooltip="Inserir na agulha (sobrescrever / Overwrite)">
                        <i class="fa-solid fa-file-arrow-down"></i>
                        <span>Sobrescrever</span>
                    </button>
                    <button type="button" class="hud-insert-btn btn-insert-selection-end" data-mode="end" data-tooltip="Anexar no fim da pista">
                        <i class="fa-solid fa-forward-step"></i>
                        <span>No fim</span>
                    </button>
                </div>
            `;
            hud.addEventListener("mousedown", (e) => e.preventDefault());
            document.body.appendChild(hud);
        }

        this._syncSpeechInsertModeUI(getSavedSpeechInsertMode());

        const hideHud = () => {
            if (hud) hud.style.display = "none";
        };

        const handleSelection = () => {
            if (typeof window === "undefined" || !window.getSelection) return;
            const sel = window.getSelection();
            if (!sel || sel.isCollapsed || !sel.rangeCount) {
                hideHud();
                return;
            }

            const range = sel.getRangeAt(0);
            const container = range.commonAncestorContainer;
            const parentEl = container.nodeType === 1 ? container : container.parentElement;
            if (!parentEl) {
                hideHud();
                return;
            }

            const bubble = parentEl.closest(".transcript-bubble");
            if (!bubble) {
                hideHud();
                return;
            }

            const wordSpans = Array.from(bubble.querySelectorAll(".word-span"));
            const selectedSpans = wordSpans.filter(span => sel.containsNode ? sel.containsNode(span, true) : false);

            if (selectedSpans.length === 0) {
                const startNode = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
                const endNode = range.endContainer.nodeType === 1 ? range.endContainer : range.endContainer.parentElement;
                const startSpan = startNode?.closest(".word-span");
                const endSpan = endNode?.closest(".word-span");
                if (startSpan && endSpan) {
                    const startIdx = wordSpans.indexOf(startSpan);
                    const endIdx = wordSpans.indexOf(endSpan);
                    if (startIdx !== -1 && endIdx !== -1) {
                        const [minIdx, maxIdx] = startIdx <= endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
                        for (let i = minIdx; i <= maxIdx; i++) {
                            selectedSpans.push(wordSpans[i]);
                        }
                    }
                }
            }

            if (selectedSpans.length === 0) {
                hideHud();
                return;
            }

            const firstSpan = selectedSpans[0];
            const lastSpan = selectedSpans[selectedSpans.length - 1];
            const inSec = parseFloat(firstSpan.getAttribute("data-start") || firstSpan.dataset?.start || 0);
            const outSec = parseFloat(lastSpan.getAttribute("data-end") || lastSpan.dataset?.end || inSec + 1);
            const dur = Math.max(0.1, outSec - inSec);

            const isSecondary = bubble.getAttribute("data-speaker-order") === "2" || bubble.getAttribute("data-audio-track") === "A2";
            const targetAudioTrack = isSecondary ? "A2" : "A1";

            const infoEl = hud.querySelector(".hud-info");
            const trackEl = hud.querySelector(".hud-track-badge");

            if (infoEl) infoEl.textContent = `${dur.toFixed(1)}s (${selectedSpans.length} palavras)`;
            if (trackEl) {
                trackEl.textContent = targetAudioTrack;
                trackEl.classList.toggle("is-secondary", isSecondary);
            }

            this._syncSpeechInsertModeUI(getSavedSpeechInsertMode());

            const rect = range.getBoundingClientRect ? range.getBoundingClientRect() : { top: 100, left: 100, width: 50 };
            hud.style.display = "inline-flex";
            const hudHeight = hud.offsetHeight || 32;
            const hudW = hud.offsetWidth || 360;
            const topPos = Math.max(8, (rect.top || 100) - hudHeight - 8);
            const left = (rect.left || 100) + ((rect.width || 50) / 2) - (hudW / 2);
            const leftPos = Math.max(8, Math.min((window.innerWidth || 1200) - hudW - 8, left));
            hud.style.top = `${topPos}px`;
            hud.style.left = `${leftPos}px`;

            hud.querySelectorAll("button[data-mode]").forEach((btn) => {
                btn.onclick = (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const chosenMode = btn.getAttribute("data-mode");
                    if (STATE.activeVideo) {
                        const dIdx = parseInt(bubble.getAttribute("data-dialogue-index") || "0", 10);
                        const d = this.activeDialogues ? this.activeDialogues[dIdx] : null;
                        const speakerId = d ? d.speaker_id : "Locutor";

                        this._executarInsercaoFala({
                            videoId: STATE.activeVideo.id,
                            inSec,
                            outSec,
                            speakerId,
                            isSecondary,
                            isConcurrent: bubble.classList.contains("overlap-bubble") || isSecondary,
                            audioTrackId: targetAudioTrack,
                            mode: chosenMode,
                            triggerLabel: `Seleção (${selectedSpans.length} ${selectedSpans.length === 1 ? "palavra" : "palavras"})`
                        });
                    }
                    hideHud();
                    sel.removeAllRanges();
                };
            });
        };

        scrollFeed.addEventListener("mouseup", () => setTimeout(handleSelection, 20));
        scrollFeed.addEventListener("touchend", () => setTimeout(handleSelection, 20));
        if (typeof document !== "undefined" && document.addEventListener) {
            document.addEventListener("mousedown", (e) => {
                if (hud && !hud.contains(e.target) && !e.target.closest("#transcript-feed-scroll")) {
                    hideHud();
                }
            });
        }
    }

    /** Segurar uma fala, ou as palavras selecionadas, e arrastar para a timeline. */
    initArrasteDeFalas() {
        const feed = document.getElementById("transcript-feed-scroll");
        ligarArrasteDeFalas(feed, (bubble, trecho) => {
            const d = this.activeDialogues?.[Number(bubble.getAttribute("data-dialogue-index"))];
            if (!d || !STATE.activeVideo) return null;
            const hud = document.getElementById("transcript-selection-hud");
            if (hud) hud.style.display = "none";
            return midiaDeFala({
                videoId: STATE.activeVideo.id,
                inicio: trecho ? trecho.inicio : d.start_time,
                fim: trecho ? trecho.fim : d.end_time,
                texto: trecho ? trecho.texto : d.text,
                falante: d.speaker_id,
                pistaAudio: bubble.getAttribute("data-audio-track"),
                simultanea: bubble.classList.contains("overlap-bubble")
            });
        });
    }

    /* ── MÉTODOS DO ASSISTENTE DE FALAS E INSPETOR DE DIARIZAÇÃO ── */
    initSpeechAssistant() {
        this.assistantDrawer = document.getElementById("speech-assistant-drawer");
        this.btnToggleDrawer = document.getElementById("btn-toggle-assistant-drawer");
        
        if (this.assistantDrawer && this.btnToggleDrawer) {
            this.drawerContent = this.assistantDrawer.querySelector(".drawer-content");
            this.toggleIcon = this.assistantDrawer.querySelector(".toggle-icon");
            this.btnUpdateClues = document.getElementById("btn-update-clues");
            this.inspectorPanel = document.getElementById("bubble-inspector-panel");
            
            this.btnToggleDrawer.addEventListener("click", () => this.toggleAssistantDrawer());
            
            if (this.btnUpdateClues) {
                this.btnUpdateClues.addEventListener("click", (e) => {
                    e.stopPropagation();
                    this.loadDiarizationClues();
                });
            }
            
            // Ouvintes de alteração automática nas configurações de pista
            const chkSilence = document.getElementById("chk-enable-silence");
            const chkQuestions = document.getElementById("chk-enable-questions");
            const chkFaces = document.getElementById("chk-enable-faces");
            const numThreshold = document.getElementById("num-silence-threshold");
            
            if (chkSilence) chkSilence.addEventListener("change", () => this.loadDiarizationClues());
            if (chkQuestions) chkQuestions.addEventListener("change", () => this.loadDiarizationClues());
            if (chkFaces) chkFaces.addEventListener("change", () => this.loadDiarizationClues());
            if (numThreshold) numThreshold.addEventListener("change", () => this.loadDiarizationClues());
        }
    }

    toggleAssistantDrawer() {
        if (!this.assistantDrawer) return;
        const isCollapsed = this.assistantDrawer.classList.contains("collapsed");
        if (isCollapsed) {
            this.assistantDrawer.classList.remove("collapsed");
            this.drawerContent.style.maxHeight = "300px";
            this.toggleIcon.style.transform = "rotate(180deg)";
            this.loadDiarizationClues();
        } else {
            this.assistantDrawer.classList.add("collapsed");
            this.drawerContent.style.maxHeight = "0px";
            this.toggleIcon.style.transform = "rotate(0deg)";
        }
    }

    async loadDiarizationClues() {
        if (!STATE.activeVideo) return;
        const silenceThreshold = parseFloat(document.getElementById("num-silence-threshold").value) || 1.2;
        const enableSilence = document.getElementById("chk-enable-silence").checked;
        const enableQuestions = document.getElementById("chk-enable-questions").checked;
        const enableFaces = document.getElementById("chk-enable-faces").checked;
        
        const cluesList = document.getElementById("assistant-clues-list");
        if (!cluesList) return;
        cluesList.innerHTML = `<div style="font-style: italic; color: var(--text-muted); font-size: var(--fs-10); text-align: center; padding: var(--sp-10) 0;"><i class="fa-solid fa-spinner fa-spin"></i> Buscando pistas...</div>`;
        
        try {
            const clues = await CapIAuAPI.fetchDiarizationClues(
                STATE.activeVideo.id,
                silenceThreshold,
                enableSilence,
                enableQuestions,
                enableFaces
            );
            
            cluesList.innerHTML = "";
            if (clues.length === 0) {
                cluesList.innerHTML = `<div style="font-style: italic; color: var(--text-muted); font-size: var(--fs-10); text-align: center; padding: var(--sp-10) 0;">Nenhuma pista detectada com as configurações atuais.</div>`;
                return;
            }
            
            clues.forEach(clue => {
                const card = document.createElement("div");
                card.className = "clue-card";
                
                let badgeClass = "";
                let badgeLabel = "";
                
                if (clue.type === "silence") {
                    badgeClass = "silence";
                    badgeLabel = `Pausa: ${clue.duration}s`;
                } else if (clue.type === "question") {
                    badgeClass = "question";
                    badgeLabel = "Pergunta";
                } else if (clue.type === "face") {
                    badgeClass = "face";
                    badgeLabel = `Rosto: ${clue.face_name}`;
                }
                
                card.innerHTML = `
                    <div class="clue-meta" style="display:flex; justify-content:space-between; align-items:center; margin-bottom:var(--sp-4);">
                        <span class="clue-badge ${badgeClass}">${badgeLabel}</span>
                        <span style="color:var(--text-muted); font-size:var(--fs-9);">${formatTimecode(clue.timestamp)}</span>
                    </div>
                    <div class="clue-context" style="font-style:italic; color:var(--text-muted); font-size:var(--fs-10); line-height:1.3; overflow:hidden; text-overflow:ellipsis; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical;">"${clue.context}"</div>
                    <div class="clue-actions" style="display:flex; gap:var(--sp-6); margin-top:var(--sp-6);">
                        <button class="btn-flat-action cyan btn-listen-clue" style="font-size:var(--fs-9); padding:var(--sp-2) var(--sp-4); background:var(--t-tint-2, color-mix(in srgb, var(--t-accent, rgb(6, 182, 212)) 10%, transparent)) !important; border-radius:3px;"><i class="fa-solid fa-play"></i> Ouvir</button>
                        <button class="btn-flat-action rose btn-inspect-clue" style="font-size:var(--fs-9); padding:var(--sp-2) var(--sp-4); background:var(--t-tint-2, rgba(244, 63, 94, 0.1)) !important; border-radius:3px;"><i class="fa-solid fa-magnifying-glass"></i> Ajustar</button>
                    </div>
                `;
                
                card.querySelector(".btn-listen-clue").addEventListener("click", (e) => {
                    e.stopPropagation();
                    const player = document.getElementById("source-video");
                    if (player) {
                        player.currentTime = Math.max(0, clue.timestamp - 2);
                        player.play();
                    }
                });
                
                card.querySelector(".btn-inspect-clue").addEventListener("click", (e) => {
                    e.stopPropagation();
                    this.inspectBubbleByTime(clue.timestamp);
                });
                
                cluesList.appendChild(card);
            });
        } catch (err) {
            cluesList.innerHTML = `<div style="color: var(--color-rose); font-size: var(--fs-10); text-align: center; padding: var(--sp-10) 0;">Erro: ${err.message}</div>`;
        }
    }

    inspectBubbleByTime(timestamp) {
        const bubbles = document.querySelectorAll(".transcript-bubble");
        let targetBubble = null;
        let targetDialogue = null;
        
        bubbles.forEach(bubble => {
            const index = parseInt(bubble.getAttribute("data-dialogue-index"));
            const dial = this.activeDialogues[index];
            if (dial && dial.start_time <= timestamp && dial.end_time >= timestamp) {
                targetBubble = bubble;
                targetDialogue = dial;
            }
        });
        
        if (!targetBubble && bubbles.length > 0) {
            let minDist = Infinity;
            bubbles.forEach(bubble => {
                const index = parseInt(bubble.getAttribute("data-dialogue-index"));
                const dial = this.activeDialogues[index];
                if (dial) {
                    const dist = Math.min(Math.abs(dial.start_time - timestamp), Math.abs(dial.end_time - timestamp));
                    if (dist < minDist) {
                        minDist = dist;
                        targetBubble = bubble;
                        targetDialogue = dial;
                    }
                }
            });
        }
        
        if (targetBubble && targetDialogue) {
            targetBubble.scrollIntoView({ behavior: "smooth", block: "center" });
            targetBubble.classList.add("highlight-glow");
            setTimeout(() => targetBubble.classList.remove("highlight-glow"), 3000);
            this.openBubbleInspector(targetDialogue, targetBubble);
        }
    }

    async openBubbleInspector(d, bubble) {
        if (!this.inspectorPanel) return;
        
        // Alarga a sidebar-right para caber transcrição + inspetor lado a lado.
        // É preciso setar a BASE flex (não só width): a sidebar é um item flex de base fixa
        // (flex: 0 0 350px no Padrão / 0 0 320px no Estúdio), então `width` sozinho é ignorado.
        // Salva o tamanho anterior (uma vez) para restaurar exatamente ao fechar.
        const sidebar = document.getElementById("sidebar-right");
        if (sidebar) {
            if (this._inspectorPrevSize === undefined) {
                this._inspectorPrevSize = { flex: sidebar.style.flex, width: sidebar.style.width };
            }
            // No Estúdio / Timeline inferior a biblioteca ocupa porcentagem larga e não sobra espaço; encolhe-a
            // temporariamente para o inspetor respirar (restaurada ao fechar).
            if ((document.body.classList.contains("studio") || document.body.classList.contains("layout-timeline-bottom") || document.body.classList.contains("layout-timeline-expanded")) && this._inspectorPrevLib === undefined) {
                const lib = document.getElementById("sidebar-left");
                if (lib) {
                    this._inspectorPrevLib = { flex: lib.style.flex, width: lib.style.width };
                    lib.style.flex = "0 0 40%";
                    lib.style.width = "";
                }
            }
            // Alarga "pegando emprestado" a largura da coluna central (players/timeline),
            // deixando um mínimo para ela. Cresce o máximo possível SEM estourar, nos dois
            // layouts. Ler getBoundingClientRect após ajustar a biblioteca força o reflow.
            const centerStage = document.querySelector(".center-stage");
            const csW = centerStage ? centerStage.getBoundingClientRect().width : 0;
            const curW = sidebar.getBoundingClientRect().width;
            const CENTER_MIN = 340; // espaço reservado p/ players/timeline durante a inspeção
            const w = Math.round(curW + Math.max(0, csW - CENTER_MIN));
            sidebar.style.flex = `0 0 ${w}px`;
            sidebar.style.width = `${w}px`;
            window.dispatchEvent(new Event("resize"));
        }
        
        this.inspectorPanel.style.display = "flex";
        this.inspectorPanel.innerHTML = "";
        
        // Renderiza cabeçalho do inspetor
        const header = document.createElement("div");
        header.className = "inspector-header";
        header.innerHTML = `
            <span><i class="fa-solid fa-magnifying-glass-chart"></i> Inspetor de Falas</span>
            <button id="btn-close-inspector" class="btn-flat-action" title="Fechar Inspetor" style="color:var(--text-secondary); font-size:var(--fs-14); background:none; border:none; cursor:pointer;"><i class="fa-solid fa-xmark"></i></button>
        `;
        header.querySelector("#btn-close-inspector").addEventListener("click", () => this.closeBubbleInspector());
        this.inspectorPanel.appendChild(header);
        
        const body = document.createElement("div");
        body.className = "inspector-body";
        
        // Seção 1: Texto selecionado
        const secText = document.createElement("div");
        secText.innerHTML = `
            <div class="inspector-section-title"><i class="fa-solid fa-quote-left" style="color:var(--accent);"></i> Trecho Selecionado</div>
            <div style="font-size:var(--fs-11); color:#fff; line-height:1.4; padding:var(--sp-8); background:rgba(255,255,255,0.03); border:1px solid var(--border-glass); border-radius:6px; font-style:italic;">
                "${d.text}"
            </div>
            <div style="display:flex; justify-content:space-between; margin-top:var(--sp-6); font-size:var(--fs-10); color:var(--text-muted);">
                <span>Início: <span id="inspector-bubble-start-tc">${formatTimecode(d.start_time)}</span></span>
                <span>Fim: <span id="inspector-bubble-end-tc">${formatTimecode(d.end_time)}</span></span>
            </div>
        `;
        body.appendChild(secText);
        
        this.currentInspectedDialogue = d;

        // Seção 2: Waveform Canvas
        const secWave = document.createElement("div");
        secWave.innerHTML = `
            <div class="inspector-section-title" style="display:flex; justify-content:space-between; align-items:center; gap:var(--sp-6);">
                <span><i class="fa-solid fa-chart-simple" style="color:var(--color-rose);"></i> Waveform de Fala & Silêncio</span>
                <div style="display:flex; align-items:center; gap:var(--sp-6);">
                    <button type="button" id="btn-realign-inspector-bubble" class="btn-flat-action cyan" style="font-size:var(--fs-10); padding:var(--sp-2) var(--sp-8); border-radius:4px; cursor:pointer; background:transparent; border:1px solid var(--t-line-weak, rgba(255,255,255,0.08));" data-tooltip="Realinhar tempos das palavras deste trecho">
                        <i class="fa-solid fa-arrows-left-right-to-line"></i> Realinhar
                    </button>
                    <button type="button" id="btn-toggle-inspector-words" class="btn-flat-action" style="font-size:var(--fs-10); padding:var(--sp-2) var(--sp-8); border-radius:4px; cursor:pointer; background:${this.inspectorShowWords ? 'color-mix(in srgb, var(--t-accent, rgb(6, 182, 212)) 20%, transparent)' : 'rgba(255,255,255,0.06)'}; color:${this.inspectorShowWords ? '#22d3ee' : '#94a3b8'}; border:1px solid ${this.inspectorShowWords ? 'color-mix(in srgb, var(--t-accent, rgb(6, 182, 212)) 40%, transparent)' : 'var(--t-line-weak, rgba(255,255,255,0.08))'};" data-tooltip="Mostrar/Esconder marcação de palavras sobre a onda">
                        <i class="fa-solid fa-font"></i> Palavras
                    </button>
                </div>
            </div>
            <div class="waveform-container">
                <canvas id="inspector-waveform" class="waveform-canvas"></canvas>
            </div>
            <div style="font-size:var(--fs-9); color:var(--text-muted); margin-top:var(--sp-4); text-align:center;">
                Clique para navegar. Duplo clique para adicionar corte.
            </div>
        `;
        body.appendChild(secWave);

        const btnRealignBubble = secWave.querySelector("#btn-realign-inspector-bubble");
        if (btnRealignBubble) {
            btnRealignBubble.addEventListener("click", (e) => {
                e.stopPropagation();
                const cur = this.currentInspectedDialogue || d;
                this.realignActiveTranscript({
                    startTime: cur.start_time,
                    endTime: cur.end_time,
                    triggerEl: btnRealignBubble
                });
            });
        }

        const btnToggleWords = secWave.querySelector("#btn-toggle-inspector-words");
        if (btnToggleWords) {
            btnToggleWords.addEventListener("click", () => {
                this.inspectorShowWords = !this.inspectorShowWords;
                localStorage.setItem("inspector-show-words", String(this.inspectorShowWords));
                btnToggleWords.style.background = this.inspectorShowWords ? 'rgba(6, 182, 212, 0.2)' : 'rgba(255,255,255,0.06)';
                btnToggleWords.style.color = this.inspectorShowWords ? '#22d3ee' : '#94a3b8';
                btnToggleWords.style.borderColor = this.inspectorShowWords ? 'rgba(6, 182, 212, 0.4)' : 'rgba(255,255,255,0.08)';
                this.renderInspectorWaveform(d);
            });
        }
        
        // Seção 3: Atribuição de Falante
        const secSpeaker = document.createElement("div");
        secSpeaker.innerHTML = `
            <div class="inspector-section-title"><i class="fa-solid fa-user-pen" style="color:var(--color-violet);"></i> Identificação do Falante</div>
            <div style="display:flex; flex-direction:column; gap:var(--sp-8);">
                <div style="display:flex; gap:var(--sp-6);">
                    <select id="sel-inspector-speaker" class="nle-select" style="flex:1; padding:var(--sp-6); border-radius:6px; border:1px solid var(--border-glass); background:rgba(0,0,0,0.3); color:#fff; font-size:var(--fs-11);">
                        <!-- Carregado via autocomplete -->
                    </select>
                </div>
                <label style="font-size:var(--fs-10); color:var(--text-secondary); display:flex; align-items:center; gap:var(--sp-4); cursor:pointer;">
                    <input type="checkbox" id="chk-global-rename"> Aplicar a TODOS os blocos de "${d.speaker_id}" neste vídeo
                </label>
                <div style="display:flex; gap:var(--sp-6); margin-top:var(--sp-4);">
                    <button id="btn-save-speaker-name" class="btn-flat-action cyan" style="font-weight:600; padding:var(--sp-6) var(--sp-12); background:var(--t-tint-3, color-mix(in srgb, var(--t-accent, rgb(6, 182, 212)) 15%, transparent)) !important; border-radius:4px;"><i class="fa-solid fa-floppy-disk"></i> Salvar Rótulo</button>
                </div>
            </div>
        `;
        body.appendChild(secSpeaker);
        
        // Seção 4: Pausas Internas
        const secLocalSilences = document.createElement("div");
        secLocalSilences.innerHTML = `
            <div class="inspector-section-title"><i class="fa-solid fa-scissors" style="color:var(--color-rose);"></i> Sugestões de Divisão Internas</div>
            <div id="inspector-local-silences-list" style="display:flex; flex-direction:column; gap:var(--sp-6); font-size:var(--fs-10);">
                <!-- Carregado via JS -->
            </div>
        `;
        body.appendChild(secLocalSilences);
        
        // Seção 5: Rostos Detectados
        const secFaces = document.createElement("div");
        secFaces.innerHTML = `
            <div class="inspector-section-title"><i class="fa-solid fa-face-smile" style="color:var(--accent);"></i> Rostos na Tela (Coincidências)</div>
            <div id="inspector-faces-grid" class="faces-grid">
                <div style="font-style:italic; color:var(--text-muted); font-size:var(--fs-9); text-align:center; grid-column: 1 / -1;">Buscando rostos coincidentes no banco de dados...</div>
            </div>
        `;
        body.appendChild(secFaces);
        
        this.inspectorPanel.appendChild(body);
        
        // Carrega autocomplete de falantes
        const speakers = await CapIAuAPI.fetchProjectSpeakers(STATE.currentProjectId).catch(() => []);
        const selectSpk = body.querySelector("#sel-inspector-speaker");
        selectSpk.innerHTML = "";
        
        const uniqueSpeakers = Array.from(new Set([d.speaker_id, ...speakers]));
        uniqueSpeakers.forEach(s => {
            const opt = document.createElement("option");
            opt.value = s;
            opt.textContent = s;
            opt.style.backgroundColor = "var(--t-surface-2, #121218)";
            opt.style.color = "#e2e8f0";
            if (s === d.speaker_id) opt.selected = true;
            selectSpk.appendChild(opt);
        });
        
        const optNew = document.createElement("option");
        optNew.value = "_new_";
        optNew.textContent = "+ Novo Falante...";
        optNew.style.backgroundColor = "var(--t-surface-2, #121218)";
        optNew.style.color = "var(--accent)";
        selectSpk.appendChild(optNew);
        
        selectSpk.addEventListener("change", async (e) => {
            if (e.target.value === "_new_") {
                const name = await showPromptDialog({
                    title: "Novo Falante",
                    message: "Digite o nome do novo falante:",
                    defaultValue: "",
                    targetEl: selectSpk
                });
                if (name && name.trim()) {
                    const cleanName = name.trim();
                    const newOpt = document.createElement("option");
                    newOpt.value = cleanName;
                    newOpt.textContent = cleanName;
                    newOpt.selected = true;
                    selectSpk.insertBefore(newOpt, optNew);
                } else {
                    selectSpk.value = d.speaker_id;
                }
            }
        });
        
        body.querySelector("#btn-save-speaker-name").addEventListener("click", async () => {
            const newSpeaker = selectSpk.value;
            if (newSpeaker === "_new_" || !newSpeaker) return;
            const globalRename = body.querySelector("#chk-global-rename").checked;
            
            try {
                await CapIAuAPI.renameSpeaker(
                    STATE.activeVideo.id,
                    d.speaker_id,
                    newSpeaker,
                    globalRename,
                    d.start_time,
                    d.end_time
                );
                this.onVideoChanged(STATE.activeVideo);
                this.closeBubbleInspector();
                STATE.emit("statusChanged", { text: `Falante renomeado para "${newSpeaker}" com sucesso!`, active: true });
            } catch (err) {
                alert(`Erro ao renomear: ${err.message}`);
            }
        });
        
        this.renderInspectorWaveform(d);
        this.renderLocalSilences(d);
        this.renderLocalFaces(d);
    }

    closeBubbleInspector() {
        if (this.inspectorPanel) {
            this.inspectorPanel.style.display = "none";
        }
        const sidebar = document.getElementById("sidebar-right");
        if (sidebar) {
            // Restaura exatamente o flex/width que a sidebar tinha antes de abrir o inspetor
            // (320px no Estúdio / 350px ou o valor arrastado no Padrão).
            const prev = this._inspectorPrevSize || { flex: "", width: "" };
            sidebar.style.flex = prev.flex;
            sidebar.style.width = prev.width;
            this._inspectorPrevSize = undefined;
        }
        // Restaura a biblioteca caso tenha sido encolhida no Estúdio ao abrir o inspetor.
        if (this._inspectorPrevLib !== undefined) {
            const lib = document.getElementById("sidebar-left");
            if (lib) {
                lib.style.flex = this._inspectorPrevLib.flex;
                lib.style.width = this._inspectorPrevLib.width;
            }
            this._inspectorPrevLib = undefined;
        }
        // Recalcula o canvas da timeline após restaurar todas as colunas.
        window.dispatchEvent(new Event("resize"));
    }

    renderInspectorWaveform(d) {
        const canvas = document.getElementById("inspector-waveform");
        if (!canvas) return;
        const ctx = canvas.getContext("2d");
        
        const rect = canvas.getBoundingClientRect();
        canvas.width = rect.width * window.devicePixelRatio;
        canvas.height = rect.height * window.devicePixelRatio;
        ctx.scale(window.devicePixelRatio, window.devicePixelRatio);
        
        const width = rect.width;
        const height = rect.height;
        const centerY = height / 2;
        
        ctx.fillStyle = "rgba(0, 0, 0, 0.4)";
        ctx.fillRect(0, 0, width, height);
        
        const duration = d.end_time - d.start_time;
        if (duration <= 0) return;
        
        const timeToX = (t) => ((t - d.start_time) / duration) * width;
        const xToTime = (x) => d.start_time + (x / width) * duration;
        
        const videoId = d.video_id || (STATE.activeVideo ? STATE.activeVideo.id : null);
        const sampled = WaveformManager.getSampledEnvelope(videoId, d.start_time, d.end_time, Math.max(20, Math.floor(width)));
        
        // 1. Renderiza a onda de áudio contínua real (espelhada bipolar)
        const maxAmp = centerY - 8;
        const clippingPoints = [];

        if (sampled && sampled.hasData && sampled.peaks.length > 0) {
            const peaks = sampled.peaks;
            const count = peaks.length;

            ctx.save();
            ctx.beginPath();
            ctx.strokeStyle = "rgba(6, 182, 212, 0.75)";
            ctx.lineWidth = 1.3;

            for (let i = 0; i < count; i++) {
                const px = (i / count) * width;
                const pMin = peaks[i].min; // negativo
                const pMax = peaks[i].max; // positivo

                const rawAmpPos = Math.abs(pMax) * maxAmp;
                const rawAmpNeg = Math.abs(pMin) * maxAmp;

                const isClipped = rawAmpPos >= maxAmp || rawAmpNeg >= maxAmp;
                const ampTop = Math.min(rawAmpPos, maxAmp);
                const ampBottom = Math.min(rawAmpNeg, maxAmp);

                if (ampTop <= 0.5 && ampBottom <= 0.5) {
                    ctx.moveTo(px, centerY - 0.5);
                    ctx.lineTo(px, centerY + 0.5);
                } else {
                    ctx.moveTo(px, centerY - ampTop);
                    ctx.lineTo(px, centerY + ampBottom);
                }

                if (isClipped) {
                    clippingPoints.push({ px, yTop: centerY - maxAmp, yBottom: centerY + maxAmp });
                }
            }
            ctx.stroke();

            // Realce de clipping nos picos saturados
            if (clippingPoints.length > 0) {
                ctx.beginPath();
                ctx.strokeStyle = "rgba(244, 63, 94, 0.9)";
                ctx.lineWidth = 1.5;
                for (const pt of clippingPoints) {
                    ctx.moveTo(pt.px - 1, pt.yTop);
                    ctx.lineTo(pt.px + 1, pt.yTop);
                    ctx.moveTo(pt.px - 1, pt.yBottom);
                    ctx.lineTo(pt.px + 1, pt.yBottom);
                }
                ctx.stroke();
            }
            ctx.restore();
        } else {
            const isLoading = WaveformManager && typeof WaveformManager.isLoading === "function" && WaveformManager.isLoading(videoId);
            ctx.save();
            ctx.beginPath();
            ctx.strokeStyle = isLoading ? "rgba(6, 182, 212, 0.4)" : "rgba(255, 255, 255, 0.2)";
            ctx.lineWidth = 1.0;
            if (isLoading) ctx.setLineDash([4, 4]);
            ctx.moveTo(2, centerY);
            ctx.lineTo(width - 2, centerY);
            ctx.stroke();
            if (isLoading && width >= 80) {
                ctx.fillStyle = "rgba(6, 182, 212, 0.75)";
                ctx.font = "italic 9px Inter, sans-serif";
                ctx.fillText("∿ extraindo áudio...", 8, centerY - 6);
            }
            ctx.restore();
        }

        // 2. Sobreposição sutil de palavras da transcrição (se ativada)
        let bubbleWords = [];
        if (STATE.activeTranscriptWords && STATE.activeTranscriptWords.length > 0) {
            bubbleWords = STATE.activeTranscriptWords.filter(w => w.start_time >= d.start_time && w.start_time <= d.end_time);
        }

        if (this.inspectorShowWords && bubbleWords.length > 0) {
            ctx.save();
            bubbleWords.forEach(w => {
                const xStart = Math.max(0, timeToX(w.start_time));
                const xEnd = Math.min(width, timeToX(w.end_time));
                const wWidth = Math.max(4, xEnd - xStart);

                // Caixa de marcação de palavra (sutil e translúcida)
                ctx.fillStyle = "rgba(6, 182, 212, 0.08)";
                ctx.fillRect(xStart, 3, wWidth, height - 6);

                ctx.strokeStyle = "rgba(6, 182, 212, 0.35)";
                ctx.lineWidth = 1.0;
                ctx.strokeRect(xStart, 3, wWidth, height - 6);

                // Rótulo da palavra
                const wordText = w.text || w.word || "";
                if (wWidth >= 14 && wordText) {
                    ctx.fillStyle = "rgba(255, 255, 255, 0.85)";
                    ctx.font = "9px Inter, system-ui, sans-serif";
                    ctx.fillText(wordText, xStart + 3, 13, wWidth - 4);
                }
            });
            ctx.restore();
        }

        // 3. Linhas de corte sugerido em pausas longas
        const silenceThreshold = parseFloat(document.getElementById("num-silence-threshold")?.value) || 1.2;
        if (bubbleWords.length > 1) {
            ctx.save();
            for (let i = 0; i < bubbleWords.length - 1; i++) {
                const gap = bubbleWords[i+1].start_time - bubbleWords[i].end_time;
                if (gap >= silenceThreshold) {
                    const cutTime = (bubbleWords[i].end_time + bubbleWords[i+1].start_time) / 2;
                    const cx = timeToX(cutTime);
                    ctx.strokeStyle = "var(--color-rose)";
                    ctx.lineWidth = 1.0;
                    ctx.setLineDash([4, 4]);
                    ctx.beginPath();
                    ctx.moveTo(cx, 0);
                    ctx.lineTo(cx, height);
                    ctx.stroke();
                    ctx.setLineDash([]);
                }
            }
            ctx.restore();
        }
        
        // 4. Ouvintes de navegação e corte
        if (!canvas._hasInspectorListeners) {
            canvas._hasInspectorListeners = true;
            
            canvas.addEventListener("click", (e) => {
                const curDiag = this.currentInspectedDialogue;
                if (!curDiag) return;
                const rectC = canvas.getBoundingClientRect();
                const clickX = e.clientX - rectC.left;
                const curDur = curDiag.end_time - curDiag.start_time;
                const targetTime = curDiag.start_time + (clickX / rectC.width) * curDur;
                const player = document.getElementById("source-video");
                if (player) {
                    player.currentTime = targetTime;
                    player.play();
                }
            });
            
            canvas.addEventListener("dblclick", async (e) => {
                const curDiag = this.currentInspectedDialogue;
                if (!curDiag) return;
                const rectC = canvas.getBoundingClientRect();
                const clickX = e.clientX - rectC.left;
                const curDur = curDiag.end_time - curDiag.start_time;
                const targetTime = curDiag.start_time + (clickX / rectC.width) * curDur;
                const formattedTime = formatTimecode(targetTime);
                
                const divisao = await pedirDivisaoDeFala({
                    title: "Dividir Fala",
                    message: `Deseja dividir a fala em ${formattedTime}? Digite o nome do novo falante:`,
                    defaultValue: (curDiag.speaker_id || "speaker") + "_2",
                    targetEl: canvas
                });
                if (divisao) {
                    try {
                        await CapIAuAPI.splitTranscript(STATE.activeVideo.id, targetTime, divisao.falante, divisao.aplicarSeguintes);
                        this.onVideoChanged(STATE.activeVideo);
                        this.closeBubbleInspector();
                    } catch (err) {
                        alert(`Falha ao dividir fala: ${extractApiErrorDetail(err)}`);
                    }
                }
            });
        }
    }

    renderLocalSilences(d) {
        const listDiv = document.getElementById("inspector-local-silences-list");
        if (!listDiv) return;
        listDiv.innerHTML = "";
        
        let bubbleWords = [];
        if (STATE.activeTranscriptWords && STATE.activeTranscriptWords.length > 0) {
            bubbleWords = STATE.activeTranscriptWords.filter(w => w.start_time >= d.start_time && w.start_time <= d.end_time);
        }
        
        const silenceThreshold = parseFloat(document.getElementById("num-silence-threshold").value) || 1.2;
        const localSilences = [];
        
        for (let i = 0; i < bubbleWords.length - 1; i++) {
            const gap = bubbleWords[i+1].start_time - bubbleWords[i].end_time;
            if (gap >= silenceThreshold) {
                const cutTime = (bubbleWords[i].end_time + bubbleWords[i+1].start_time) / 2;
                localSilences.push({
                    timestamp: cutTime,
                    duration: gap,
                    wordBefore: bubbleWords[i].word,
                    wordAfter: bubbleWords[i+1].word
                });
            }
        }
        
        if (localSilences.length === 0) {
            listDiv.innerHTML = `<div style="font-style: italic; color: var(--text-muted); font-size: var(--fs-9); text-align: center; padding: var(--sp-4) 0;">Nenhuma pausa longa dentro deste balão.</div>`;
            return;
        }
        
        localSilences.forEach(s => {
            const row = document.createElement("div");
            row.style.display = "flex";
            row.style.alignItems = "center";
            row.style.justifyContent = "space-between";
            row.style.padding = "6px";
            row.style.background = "rgba(255,255,255,0.02)";
            row.style.border = "1px solid var(--border-glass)";
            row.style.borderRadius = "4px";
            row.style.marginBottom = "4px";
            
            row.innerHTML = `
                <div style="display:flex; flex-direction:column; gap:var(--sp-2);">
                    <span style="font-weight:600; color:var(--color-rose);"><i class="fa-solid fa-volume-xmark"></i> Pausa de ${s.duration.toFixed(1)}s</span>
                    <span style="color:var(--text-muted); font-size:var(--fs-9);">Entre "${s.wordBefore}" e "${s.wordAfter}" às ${formatTimecode(s.timestamp)}</span>
                </div>
                <div style="display:flex; gap:var(--sp-4);">
                    <button class="btn-flat-action cyan btn-listen-silence" title="Ouvir" style="background:none; border:none; cursor:pointer;"><i class="fa-solid fa-play"></i></button>
                    <button class="btn-flat-action rose btn-split-silence" title="Dividir aqui" style="font-size:var(--fs-9); padding:var(--sp-2) var(--sp-4); background:var(--t-tint-2, rgba(244, 63, 94, 0.1)) !important; border-radius:3px; cursor:pointer;"><i class="fa-solid fa-scissors"></i> Dividir</button>
                </div>
            `;
            
            row.querySelector(".btn-listen-silence").addEventListener("click", (e) => {
                e.stopPropagation();
                const player = document.getElementById("source-video");
                if (player) {
                    player.currentTime = Math.max(0, s.timestamp - 2);
                    player.play();
                }
            });
            
            row.querySelector(".btn-split-silence").addEventListener("click", async (e) => {
                e.stopPropagation();
                const targetBtn = e.currentTarget;
                const divisao = await pedirDivisaoDeFala({
                    title: "Dividir Fala no Silêncio",
                    message: `Dividir fala às ${formatTimecode(s.timestamp)}? Digite o nome do novo falante:`,
                    defaultValue: d.speaker_id + "_2",
                    targetEl: targetBtn
                });
                if (divisao) {
                    try {
                        await CapIAuAPI.splitTranscript(STATE.activeVideo.id, s.timestamp, divisao.falante, divisao.aplicarSeguintes);
                        this.onVideoChanged(STATE.activeVideo);
                        this.closeBubbleInspector();
                    } catch (err) {
                        alert(`Falha ao dividir fala: ${extractApiErrorDetail(err)}`);
                    }
                }
            });
            
            listDiv.appendChild(row);
        });
    }

    async renderLocalFaces(d) {
        const grid = document.getElementById("inspector-faces-grid");
        if (!grid) return;
        
        try {
            const allFaces = await CapIAuAPI.fetchVideoFaces(STATE.activeVideo.id).catch(() => []);
            const localFaces = allFaces.filter(f => f.timestamp >= d.start_time - 0.5 && f.timestamp <= d.end_time + 0.5);
            
            grid.innerHTML = "";
            if (localFaces.length === 0) {
                grid.innerHTML = `<div style="font-style: italic; color: var(--text-muted); font-size: var(--fs-9); text-align: center; grid-column: 1 / -1; padding: var(--sp-4) 0;">Nenhum rosto detectado neste trecho do vídeo.</div>`;
                return;
            }
            
            const uniqueFacesMap = new Map();
            localFaces.forEach(f => {
                const label = f.name || `Rosto #${f.id}`;
                if (!uniqueFacesMap.has(label)) {
                    uniqueFacesMap.set(label, f);
                }
            });
            
            uniqueFacesMap.forEach((face, label) => {
                const card = document.createElement("div");
                card.className = "face-thumb-card";
                card.setAttribute("title", `Rosto detectado em ${formatTimecode(face.timestamp)}`);
                
                card.innerHTML = `
                    <img src="/api/face/${face.id}/thumbnail" alt="${label}" onerror="this.src='https://placehold.co/45x45/181824/ffffff?text=?'">
                    <span style="font-size:var(--fs-9); text-overflow:ellipsis; overflow:hidden; width:100%; white-space:nowrap;">${label}</span>
                    <button class="btn-flat-action cyan" style="font-size: var(--fs-9); padding: var(--sp-2) var(--sp-4); margin-top:var(--sp-2); background:var(--t-tint-2, color-mix(in srgb, var(--t-accent, rgb(6, 182, 212)) 10%, transparent)) !important; border-radius:3px; cursor:pointer;" title="Usar este nome"><i class="fa-solid fa-check"></i> Atribuir</button>
                `;
                
                const actionBtn = card.querySelector("button");
                const assignAction = async (e) => {
                    e.stopPropagation();
                    if (!face.name) {
                        const name = await showPromptDialog({
                            title: "Rotular Rosto",
                            message: "Este rosto ainda não está rotulado. Digite o nome da pessoa:",
                            defaultValue: "",
                            targetEl: e.currentTarget
                        });
                        if (name && name.trim()) {
                            try {
                                await CapIAuAPI.labelFace(face.id, name.trim());
                                face.name = name.trim();
                            } catch (err) {
                                alert(`Falha ao rotular rosto: ${err.message}`);
                                return;
                            }
                        } else {
                            return;
                        }
                    }
                    
                    const selectSpk = document.getElementById("sel-inspector-speaker");
                    if (selectSpk) {
                        let optExists = false;
                        for (let i = 0; i < selectSpk.options.length; i++) {
                            if (selectSpk.options[i].value === face.name) {
                                optExists = true;
                                selectSpk.selectedIndex = i;
                                break;
                            }
                        }
                        if (!optExists) {
                            const newOpt = document.createElement("option");
                            newOpt.value = face.name;
                            newOpt.textContent = face.name;
                            newOpt.selected = true;
                            selectSpk.insertBefore(newOpt, selectSpk.firstChild);
                        }
                        
                        const btnSave = document.getElementById("btn-save-speaker-name");
                        if (btnSave) btnSave.click();
                    }
                };
                
                card.addEventListener("click", assignAction);
                grid.appendChild(card);
            });
        } catch (err) {
            grid.innerHTML = `<div style="color: var(--color-rose); font-size: var(--fs-9); text-align: center; grid-column: 1 / -1;">Erro ao carregar rostos: ${err.message}</div>`;
        }
    }

    showCustomContextMenu(clientX, clientY, word, dialogue, bubble) {
        // Menu na janela da fala (Falas destacada = janela destacada).
        const doc = bubble?.ownerDocument || document;
        const oldMenu = doc.getElementById("custom-speech-context-menu");
        if (oldMenu) oldMenu.remove();
        
        const savedMode = getSavedSpeechInsertMode();
        const menu = doc.createElement("div");
        menu.id = "custom-speech-context-menu";
        menu.className = "custom-context-menu";
        menu.style.left = `${clientX}px`;
        menu.style.top = `${clientY}px`;
        
        menu.innerHTML = `
            <div class="menu-item" id="ctx-play"><i class="fa-solid fa-play"></i> Reproduzir daqui</div>
            <div class="menu-item" id="ctx-split" style="color:var(--color-rose);"><i class="fa-solid fa-scissors"></i> Dividir fala aqui</div>
            <div class="menu-item" id="ctx-inspect"><i class="fa-solid fa-magnifying-glass"></i> Inspecionar diálogo</div>
            <div class="menu-item" id="ctx-realign-bubble"><i class="fa-solid fa-arrows-left-right-to-line"></i> Realinhar tempos desta fala</div>
            <div class="menu-separator"></div>
            <div class="menu-item${savedMode === "ripple" ? " active-default" : ""}" id="ctx-insert-ripple" data-mode="ripple"><i class="fa-solid fa-file-import"></i><span class="menu-item-text">Inserir na agulha (empurrar)</span></div>
            <div class="menu-item${savedMode === "overwrite" ? " active-default" : ""}" id="ctx-insert-overwrite" data-mode="overwrite"><i class="fa-solid fa-file-arrow-down"></i><span class="menu-item-text">Inserir na agulha (sobrescrever)</span></div>
            <div class="menu-item${savedMode === "end" ? " active-default" : ""}" id="ctx-insert-end" data-mode="end"><i class="fa-solid fa-forward-step"></i><span class="menu-item-text">Inserir no fim</span></div>
        `;
        
        doc.body.appendChild(menu);

        const win = doc.defaultView || window;
        const menuW = menu.offsetWidth || 240;
        const menuH = menu.offsetHeight || 220;
        menu.style.left = `${Math.max(8, Math.min((win?.innerWidth || 1200) - menuW - 8, clientX))}px`;
        menu.style.top = `${Math.max(8, Math.min((win?.innerHeight || 800) - menuH - 8, clientY))}px`;
        
        const closeMenu = () => {
            menu.remove();
            doc.removeEventListener("click", closeMenu);
        };
        setTimeout(() => doc.addEventListener("click", closeMenu), 50);
        
        menu.querySelector("#ctx-play").addEventListener("click", () => {
            const player = getActiveElement("source-video");
            if (player) {
                player.currentTime = word.start_time;
                player.play();
            }
        });
        
        menu.querySelector("#ctx-split").addEventListener("click", async () => {
            const formattedTime = formatTimecode(word.start_time);
            const divisao = await pedirDivisaoDeFala({
                title: "Dividir Fala",
                message: `Dividir fala às ${formattedTime}? Digite o nome do novo falante:`,
                defaultValue: dialogue.speaker_id + "_2",
                targetEl: menu
            });
            if (divisao) {
                try {
                    await CapIAuAPI.splitTranscript(STATE.activeVideo.id, word.start_time, divisao.falante, divisao.aplicarSeguintes);
                    this.onVideoChanged(STATE.activeVideo);
                    this.closeBubbleInspector();
                } catch (err) {
                    alert(`Falha ao dividir fala: ${extractApiErrorDetail(err)}`);
                }
            }
        });
        
        menu.querySelector("#ctx-inspect").addEventListener("click", () => {
            this.openBubbleInspector(dialogue, bubble);
        });

        menu.querySelector("#ctx-realign-bubble")?.addEventListener("click", () => {
            this.realignActiveTranscript({
                startTime: dialogue.start_time,
                endTime: dialogue.end_time,
                triggerEl: bubble
            });
        });

        const inserirFalaComModo = (mode) => {
            if (!STATE.activeVideo || !dialogue) return;
            const isSecondary = bubble?.getAttribute?.("data-speaker-order") === "2" || bubble?.getAttribute?.("data-audio-track") === "A2";
            const targetTrack = isSecondary ? "A2" : "A1";
            this._executarInsercaoFala({
                videoId: STATE.activeVideo.id,
                inSec: dialogue.start_time,
                outSec: dialogue.end_time,
                speakerId: dialogue.speaker_id,
                isSecondary,
                isConcurrent: bubble?.classList?.contains?.("overlap-bubble") || isSecondary,
                audioTrackId: targetTrack,
                mode
            });
        };

        menu.querySelector("#ctx-insert-ripple")?.addEventListener("click", () => inserirFalaComModo("ripple"));
        menu.querySelector("#ctx-insert-overwrite")?.addEventListener("click", () => inserirFalaComModo("overwrite"));
        menu.querySelector("#ctx-insert-end")?.addEventListener("click", () => inserirFalaComModo("end"));
    }


    async renderVision(frames) {
        if (!this.visionContainer) return;
        this.visionContainer.innerHTML = "";

        if (frames.length === 0) {
            // Frames vêm do Qdrant, não do SQL: um clipe pode estar 'analyzed' (visão já
            // rodou, descrição gravada) e ainda assim voltar frames=[] se o Qdrant estiver
            // com trava exclusiva de outro processo (ex.: o worker de lote rodando). Sem
            // essa distinção a mensagem manda o usuário reanalisar algo que já foi feito.
            const status = STATE.activeVideo?.status;
            this.visionContainer.innerHTML = (status === "analyzed")
                ? `<div class="empty-state-text">A visão deste clipe já foi analisada, mas o índice de busca visual está ocupado agora (provavelmente por uma análise em lote rodando). Os frames voltam a aparecer quando ele terminar.</div>`
                : `<div class="empty-state-text">Visão IA não executada para este B-Roll. Clique em "Análise Visão" na biblioteca.</div>`;
            return;
        }

        // 1. Criar container de tags de marcações no topo
        const tagsHeader = document.createElement("div");
        tagsHeader.className = "vision-tags-header";
        tagsHeader.style.display = "flex";
        tagsHeader.style.flexDirection = "column";
        tagsHeader.style.gap = "6px";
        tagsHeader.style.marginBottom = "15px";
        tagsHeader.style.padding = "10px";
        tagsHeader.style.borderRadius = "8px";
        tagsHeader.style.border = "1px solid var(--border-glass)";
        tagsHeader.style.background = "rgba(0, 0, 0, 0.2)";
        tagsHeader.innerHTML = `
            <div style="font-size:var(--fs-11); color:var(--text-secondary); text-transform:uppercase; letter-spacing:0.5px; font-weight:600; display:flex; align-items:center; gap:var(--sp-6);">
                <i class="fa-solid fa-tags" style="color:var(--accent);"></i> Pessoas/Objetos Marcados:
            </div>
            <div class="vision-tags-list" style="display:flex; flex-wrap:wrap; gap:var(--sp-6);">
                <span style="font-size:var(--fs-11); color:var(--text-secondary); font-style:italic;">Carregando marcações...</span>
            </div>
        `;
        this.visionContainer.appendChild(tagsHeader);
        
        const tagsListEl = tagsHeader.querySelector(".vision-tags-list");

        // 2. Criar container da lista de descrição dos frames
        const framesListContainer = document.createElement("div");
        framesListContainer.className = "vision-frames-list";
        framesListContainer.style.display = "flex";
        framesListContainer.style.flexDirection = "column";
        framesListContainer.style.gap = "10px";
        this.visionContainer.appendChild(framesListContainer);

        frames.forEach(f => {
            const row = document.createElement("div");
            row.className = "transcript-bubble vision-bubble";
            row.style.marginBottom = "0px";
            row.style.cursor = "pointer";
            row.innerHTML = `
                <div class="bubble-meta" style="margin-bottom: var(--sp-6); display: flex; align-items: center; width: 100%;">
                    <span class="speaker-name" style="color: var(--accent); font-weight:700;"><i class="fa-solid fa-eye" style="font-size: var(--fs-9); margin-right: var(--sp-4);"></i> VISÃO IA</span>
                    <span class="bubble-time" style="font-family: monospace; font-size:var(--fs-10); color: var(--text-secondary); margin-left: auto;">${formatTimecode(f.timestamp)}</span>
                    <button class="btn-card-action btn-play-vision" style="margin-left: var(--sp-10); color: var(--text-muted); background: transparent; border:none; cursor:pointer;" title="Assistir"><i class="fa-solid fa-play"></i></button>
                </div>
                <div class="bubble-text vision-description" style="user-select: text; cursor: text; font-size: var(--fs-12); line-height: 1.5; color: var(--text-primary);">${f.description}</div>
            `;
            
            const descDiv = row.querySelector(".vision-description");
            descDiv.addEventListener("mouseup", (e) => {
                // Seleção e botão na janela do texto (Visão destacada = janela destacada).
                const doc = descDiv.ownerDocument || document;
                const selection = (doc.defaultView || window).getSelection();
                const selectedText = selection.toString().trim();
                if (selectedText.length > 1) {
                    e.stopPropagation();
                    this.showFloatingLinkButton(e.clientX, e.clientY, selectedText, f.timestamp, STATE.activeVideo.id, doc);
                }
            });

            row.addEventListener("click", (e) => {
                const selection = window.getSelection();
                if (selection && selection.toString().trim().length > 0) {
                    // Ignora o clique se o usuário estiver apenas selecionando texto
                    return;
                }
                const player = document.getElementById("source-video");
                if (player) {
                    player.currentTime = f.timestamp;
                    player.play();
                }
            });
            framesListContainer.appendChild(row);
        });

        // 3. Carregar marcações/tags
        if (STATE.activeVideo) {
            try {
                const faces = await CapIAuAPI.fetchVideoFaces(STATE.activeVideo.id);
                const uniqueNames = [...new Set(faces.map(face => face.name).filter(n => n))];
                tagsListEl.innerHTML = "";
                if (uniqueNames.length === 0) {
                    tagsListEl.innerHTML = `<span style="font-size:var(--fs-11); color:var(--text-secondary); font-style:italic;">Nenhuma pessoa ou objeto marcado neste vídeo.</span>`;
                } else {
                    uniqueNames.forEach(name => {
                        const tag = document.createElement("span");
                        tag.textContent = name;
                        tag.className = "badge";
                        tag.style.fontSize = "var(--fs-10)";
                        tag.style.padding = "3px 8px";
                        tag.style.borderRadius = "12px";
                        tag.style.background = "rgba(6, 182, 212, 0.15)";
                        tag.style.border = "1px solid rgba(6, 182, 212, 0.4)";
                        tag.style.color = "var(--accent)";
                        tagsListEl.appendChild(tag);
                    });
                }
            } catch (err) {
                console.error("Erro ao carregar faces do vídeo para tags da visão:", err);
                tagsListEl.innerHTML = `<span style="font-size:var(--fs-11); color:var(--text-secondary); font-style:italic;">Erro ao carregar marcações.</span>`;
            }
        }
    }

    toggleScissorsUI(active) {
        if (!this.btnScissors) return;
        if (active) {
            this.btnScissors.classList.add("active");
            this.btnScissors.title = "Modo Tesoura Ativo (Clique nas palavras para cortar/separar falante)";
        } else {
            this.btnScissors.classList.remove("active");
            this.btnScissors.title = "Modo Tesoura (Dividir Falas)";
        }
    }

    async _syncVideoOverlapMetadata(videoId) {
        try {
            const pid = STATE.currentProjectId;
            if (!pid || !videoId) return;
            const resp = await CapIAuAPI.fetchVideos(pid);
            const list = Array.isArray(resp) ? resp : (resp?.videos || []);
            const freshVid = list.find(v => Number(v?.id) === Number(videoId));
            if (!freshVid) return;
            const nextOverlaps = Array.isArray(freshVid.overlapping_speech) ? freshVid.overlapping_speech : undefined;
            if (Array.isArray(STATE.allVideos)) {
                const idx = STATE.allVideos.findIndex(v => Number(v?.id) === Number(videoId));
                if (idx >= 0) {
                    if (nextOverlaps) STATE.allVideos[idx].overlapping_speech = nextOverlaps;
                    else delete STATE.allVideos[idx].overlapping_speech;
                }
            }
            if (STATE.activeVideo && Number(STATE.activeVideo.id) === Number(videoId)) {
                if (nextOverlaps) STATE.activeVideo.overlapping_speech = nextOverlaps;
                else delete STATE.activeVideo.overlapping_speech;
            }
        } catch (_) { /* best-effort */ }
    }

    async realignActiveTranscript({ startTime = null, endTime = null, triggerEl = null } = {}) {
        const video = STATE.activeVideo;
        const avisar = (msg, tipo = "info") => {
            if (typeof window !== "undefined" && typeof window.showToast === "function") {
                window.showToast(msg, tipo, triggerEl || undefined);
            } else if (tipo === "error") {
                alert(msg);
            }
        };
        if (!video || !video.id) {
            avisar("Selecione um vídeo com transcrição para realinhar os tempos.", "warning");
            return null;
        }
        if (!(STATE.activeTranscriptWords?.length || STATE.activeTranscript?.length)) {
            avisar("Este vídeo ainda não possui palavras transcritas para realinhar.", "warning");
            return null;
        }

        const isButton = Boolean(triggerEl && triggerEl.tagName === "BUTTON");
        if (isButton && triggerEl.dataset.realignBusy === "1") {
            return null;
        }
        let origOpacity = null;
        if (isButton) {
            if (!triggerEl.dataset.origHtml) {
                triggerEl.dataset.origHtml = triggerEl.innerHTML;
            }
            triggerEl.dataset.realignBusy = "1";
            triggerEl.classList.add("btn-thumb-click-pulse");
            triggerEl.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i>';
            triggerEl.disabled = true;
        } else if (triggerEl && triggerEl.style) {
            origOpacity = triggerEl.style.opacity;
            triggerEl.style.opacity = "0.65";
            STATE.emit("statusChanged", { text: "Realinhando tempos...", active: true });
        }

        const videoId = video.id;
        const inspectedBefore = (this.inspectorPanel && this.inspectorPanel.style.display !== "none")
            ? this.currentInspectedDialogue
            : null;
        let ok = false;
        try {
            const resp = await CapIAuAPI.realignTranscript(videoId, {
                startTime,
                endTime,
                projectId: STATE.currentProjectId
            });
            const fb = formatRealignFeedback(resp);
            ok = fb.ok;

            if (ok) {
                const fresh = await CapIAuAPI.fetchTranscript(videoId);
                if (STATE.activeVideo?.id === videoId) {
                    STATE.activeTranscriptWords = fresh.words || [];
                    STATE.activeTranscriptVideoId = videoId;
                    this._preserveInspectorOnNextRender = Boolean(inspectedBefore);
                    try {
                        STATE.activeTranscript = fresh.dialogues || [];
                    } finally {
                        this._preserveInspectorOnNextRender = false;
                    }

                    if (inspectedBefore && STATE.activeTranscript.length > 0) {
                        let bestDiag = null;
                        let bestOverlap = -1;
                        STATE.activeTranscript.forEach((diag) => {
                            const ov = Math.min(diag.end_time, inspectedBefore.end_time) - Math.max(diag.start_time, inspectedBefore.start_time);
                            if (ov > bestOverlap) {
                                bestOverlap = ov;
                                bestDiag = diag;
                            }
                        });
                        if (bestDiag && bestOverlap >= 0) {
                            this.currentInspectedDialogue = bestDiag;
                            if (this.inspectorPanel) {
                                const startEl = this.inspectorPanel.querySelector("#inspector-bubble-start-tc");
                                const endEl = this.inspectorPanel.querySelector("#inspector-bubble-end-tc");
                                if (startEl) startEl.textContent = formatTimecode(bestDiag.start_time);
                                if (endEl) endEl.textContent = formatTimecode(bestDiag.end_time);
                            }
                            this.renderInspectorWaveform(bestDiag);
                            this.renderLocalSilences(bestDiag);
                        } else {
                            this.closeBubbleInspector();
                        }
                    } else if (inspectedBefore) {
                        this.closeBubbleInspector();
                    }
                }
                // O Inspetor de Mídia pode estar aberto no mesmo vídeo: com os tempos antigos,
                // salvar uma fala lá deixaria palavra repetida.
                await window.libraryInstance?.refreshInspectorDialogue?.(videoId);
                await this._syncVideoOverlapMetadata(videoId);
                if (typeof window !== "undefined" && typeof window.SEQUENCE_INDEX?.render === "function") {
                    window.SEQUENCE_INDEX.render({ force: true });
                }
            }

            avisar(fb.message, fb.toastType);
            return resp;
        } catch (err) {
            avisar(`Falha ao realinhar tempos: ${extractApiErrorDetail(err)}`, "error");
            return null;
        } finally {
            if (isButton) {
                const restore = () => {
                    if (triggerEl.isConnected && triggerEl.dataset.origHtml !== undefined) {
                        triggerEl.innerHTML = triggerEl.dataset.origHtml;
                    }
                    triggerEl.disabled = false;
                    triggerEl.classList.remove("btn-thumb-click-pulse");
                    delete triggerEl.dataset.realignBusy;
                };
                if (ok) {
                    triggerEl.innerHTML = '<i class="fa-solid fa-check" style="color: var(--color-cyan);"></i>';
                    setTimeout(restore, 1200);
                } else {
                    restore();
                }
            } else if (triggerEl && triggerEl.style) {
                triggerEl.style.opacity = origOpacity ?? "";
            }
        }
    }

    async splitTranscript(startTime, targetEl = null) {
        if (!STATE.activeVideo) return;
        const divisao = await pedirDivisaoDeFala({
            title: "Dividir Falas (Modo Tesoura)",
            message: "Digite o ID/Nome do novo falante a partir deste ponto:",
            defaultValue: "",
            targetEl: targetEl || this.btnScissors
        });
        if (!divisao) return;
        
        try {
            await CapIAuAPI.splitTranscript(STATE.activeVideo.id, startTime, divisao.falante, divisao.aplicarSeguintes);
            STATE.activeScissorsMode = false;
            // Força o reload da transcrição
            this.onVideoChanged(STATE.activeVideo);
        } catch (e) {
            alert(`Falha ao dividir transcrição: ${extractApiErrorDetail(e)}`);
        }
    }

    async runClustering(triggerEl = null) {
        // Antes de agrupar: o que será refeito e o que fica (vínculos feitos à mão não se perdem)
        let previa = null;
        try { previa = await CapIAuAPI.previewClusterThemes(STATE.currentProjectId); } catch (_) { /* sem prévia: pergunta só o básico */ }
        const ok = await showConfirmModal({
            title: "Agrupamento Temático por IA",
            message: this.mensagemDoAgrupamento(previa),
            confirmText: "Agrupar Temas",
            cancelText: "Cancelar",
            danger: false,
            target: triggerEl || this.getThemesContainer()
        });
        if (ok) {
            await CapIAuAPI.clusterThemes(STATE.currentProjectId);
            alert("Clustering temático iniciado em background.");
            this.loadThemes();
        }
    }

    // Texto da confirmação do agrupamento (item 16): quantos vínculos são refeitos e quantos ficam.
    mensagemDoAgrupamento(p) {
        const base = "IA analisará todas as falas das entrevistas gravadas para agrupar temas em comum.";
        if (!p) return `${base} Prosseguir?`;
        const n = (x, um, varios) => `${x} ${x === 1 ? um : varios}`;
        const linhas = [
            base,
            "",
            `Serão refeitos: ${n(p.automaticos, "vínculo automático", "vínculos automáticos")}.`,
            `Ficam como estão: ${n(p.manuais, "vínculo feito à mão", "vínculos feitos à mão")}.`,
        ];
        if (p.exclusoes) linhas.push(`${n(p.exclusoes, "trecho que você tirou de um tema não volta", "trechos que você tirou de um tema não voltam")} a ele.`);
        if (p.temas_fixados) linhas.push(`${n(p.temas_fixados, "tema fixado mantém", "temas fixados mantêm")} nome, descrição e centro.`);
        if (p.automaticos && !p.manuais) linhas.push("", "Vínculos de antes desta versão contam como automáticos: não dá para saber quais foram feitos à mão.");
        linhas.push("", "Prosseguir?");
        return linhas.join("\n");
    }

    mensagemDoErro(e) {
        try {
            const d = JSON.parse(e.message)?.detail;
            if (typeof d === "string" && d) return d;
        } catch (_) { /* corpo que não é JSON */ }
        return e?.message || "Erro inesperado.";
    }

    atributoSeguro(txt) {
        return this.escapeHtml(txt).replace(/"/g, "&quot;");
    }

    getThemesContainer() {
        return getActiveElement("theme-list") || this.themesContainer;
    }

    onLibraryPopoutReady(win) {
        if (!win || !win.document) return;
        this.themesContainer = win.document.getElementById("theme-list") || this.getThemesContainer();
        const activeTab = win.document.querySelector("#sidebar-left .tab-content.active")?.id;
        if (activeTab === "tab-themes" || !this.allThemes) {
            this.loadThemes();
        } else {
            this.renderThemesList();
        }
    }

    onLibraryPopoutRestored() {
        this.themesContainer = document.getElementById("theme-list") || this.getThemesContainer();
        const activeTab = document.querySelector("#sidebar-left .tab-content.active")?.id;
        if (activeTab === "tab-themes" || !this.allThemes) {
            this.loadThemes();
        } else {
            this.renderThemesList();
        }
    }

    avisarTema(msg, tipo = "info", alvo = null) {
        if (window.showToast) window.showToast(msg, tipo, alvo || undefined);
        else if (tipo === "error") alert(msg);
    }

    async alternarTemaFixado(t, botao) {
        try {
            await CapIAuAPI.updateTheme(t.id, { pinned: !t.pinned });
            this.avisarTema(t.pinned ? `Tema "${t.title}" solto.` : `Tema "${t.title}" fixado.`, "success", botao);
            await this.loadThemes();
        } catch (e) {
            this.avisarTema(`Não foi possível ${t.pinned ? "soltar" : "fixar"} o tema: ${this.mensagemDoErro(e)}`, "error", botao);
        }
    }

    // O editor abre dentro do próprio cartão (empurra o que vem depois, não sobrepõe nada)
    _abrirEditorDoCartao(card, html) {
        const ed = card.querySelector(".theme-card-editor");
        if (!ed) return null;
        ed.innerHTML = html;
        ed.style.display = "flex";
        return ed;
    }

    _fecharEditorDoCartao(card) {
        const ed = card.querySelector(".theme-card-editor");
        if (ed) { ed.style.display = "none"; ed.innerHTML = ""; }
    }

    abrirRenomearTema(t, card) {
        const ed = this._abrirEditorDoCartao(card, `
            <label style="font-size: var(--fs-9); color: var(--text-muted);">Novo nome do tema</label>
            <input type="text" class="theme-rename-input" maxlength="120" spellcheck="false" autocomplete="off" value="${this.atributoSeguro(t.title)}" style="width:100%; box-sizing:border-box; background: var(--t-surface-1, rgba(0,0,0,0.5)); color: var(--text-primary); border:1px solid var(--accent); border-radius:4px; padding: var(--sp-4) var(--sp-6); font-size: var(--fs-11); font-family: inherit; outline: none;">
            <div class="theme-editor-erro" role="alert" style="display:none; font-size: var(--fs-10); color: var(--color-rose); line-height: 1.35;"></div>
            <div style="display:flex; gap:var(--sp-6);">
                <button class="btn-primary theme-rename-ok" style="padding: var(--sp-4) var(--sp-8); font-size: var(--fs-9); height: 22px; border-radius: 4px; cursor: pointer; border: none;">Salvar nome</button>
                <button class="btn-secondary theme-rename-cancel" style="padding: var(--sp-4) var(--sp-8); font-size: var(--fs-9); height: 22px; border-radius: 4px; cursor: pointer; border: 1px solid var(--border-glass); color: var(--text-primary);">Cancelar</button>
            </div>`);
        if (!ed) return;
        const input = ed.querySelector(".theme-rename-input");
        const erro = ed.querySelector(".theme-editor-erro");
        const salvar = async () => {
            const novo = input.value.trim();
            erro.style.display = "none";
            if (!novo) { erro.textContent = "O nome do tema não pode ficar vazio."; erro.style.display = "block"; return; }
            if (novo === t.title) { this._fecharEditorDoCartao(card); return; }
            try {
                await CapIAuAPI.updateTheme(t.id, { title: novo });
                this.avisarTema(`Tema renomeado para "${novo}".`, "success", ed);
                await this.loadThemes();
            } catch (e) {
                // Nome repetido volta como aviso claro do servidor, sem sair do editor
                erro.textContent = this.mensagemDoErro(e);
                erro.style.display = "block";
                input.focus();
            }
        };
        ed.querySelector(".theme-rename-ok").addEventListener("click", (e) => { e.stopPropagation(); salvar(); });
        ed.querySelector(".theme-rename-cancel").addEventListener("click", (e) => { e.stopPropagation(); this._fecharEditorDoCartao(card); });
        input.addEventListener("keydown", (e) => {
            if (e.key === "Enter") { e.preventDefault(); salvar(); }
            else if (e.key === "Escape") { e.preventDefault(); this._fecharEditorDoCartao(card); }
        });
        input.focus();
        input.select();
    }

    abrirJuntarTema(t, card, todos) {
        const outros = (todos || []).filter(o => o.id !== t.id);
        if (!outros.length) { this.avisarTema("Não há outro tema para juntar.", "info"); return; }
        const opcoes = outros.map(o => `<option value="${o.id}">${this.escapeHtml(o.title)} (${o.segments_count || 0} trechos)</option>`).join("");
        const ed = this._abrirEditorDoCartao(card, `
            <label style="font-size: var(--fs-9); color: var(--text-muted);">Juntar "${this.escapeHtml(t.title)}" em:</label>
            <select class="theme-merge-select nle-select" style="width:100%; box-sizing:border-box; padding: var(--sp-4) var(--sp-6); border-radius: 4px; border: 1px solid var(--border-glass); background: var(--t-surface-1, rgba(0,0,0,0.4)); color: var(--text-primary); font-size: var(--fs-10);">${opcoes}</select>
            <div class="theme-editor-erro" role="alert" style="display:none; font-size: var(--fs-10); color: var(--color-rose); line-height: 1.35;"></div>
            <div style="display:flex; gap:var(--sp-6);">
                <button class="btn-primary theme-merge-ok" style="padding: var(--sp-4) var(--sp-8); font-size: var(--fs-9); height: 22px; border-radius: 4px; cursor: pointer; border: none;">Juntar…</button>
                <button class="btn-secondary theme-merge-cancel" style="padding: var(--sp-4) var(--sp-8); font-size: var(--fs-9); height: 22px; border-radius: 4px; cursor: pointer; border: 1px solid var(--border-glass); color: var(--text-primary);">Cancelar</button>
            </div>`);
        if (!ed) return;
        const sel = ed.querySelector(".theme-merge-select");
        const erro = ed.querySelector(".theme-editor-erro");
        ed.querySelector(".theme-merge-cancel").addEventListener("click", (e) => { e.stopPropagation(); this._fecharEditorDoCartao(card); });
        ed.querySelector(".theme-merge-ok").addEventListener("click", async (e) => {
            e.stopPropagation();
            const destino = outros.find(o => String(o.id) === sel.value);
            if (!destino) return;
            const n = t.segments_count || 0;
            const ok = await showConfirmModal({
                title: "Juntar temas",
                message: `${n} ${n === 1 ? "trecho de" : "trechos de"} "${t.title}" ${n === 1 ? "passa" : "passam"} para "${destino.title}", que mantém o nome e a descrição.\n` +
                    `O tema "${t.title}" deixa de existir. Os trechos que você pôs ou tirou à mão vão juntos.${t.pinned ? `\n"${destino.title}" passa a ficar fixado, porque "${t.title}" estava.` : ""}\n\nJuntar?`,
                confirmText: "Juntar",
                cancelText: "Cancelar",
                danger: true,
                target: ed
            });
            if (!ok) return;
            try {
                const r = await CapIAuAPI.mergeTheme(t.id, destino.id);
                const moved = r.trechos_que_mudaram_de_lugar ?? n;
                this.avisarTema(`${moved} ${moved === 1 ? "trecho passou" : "trechos passaram"} para "${destino.title}".`, "success");
                await this.loadThemes();
            } catch (err) {
                erro.textContent = this.mensagemDoErro(err);
                erro.style.display = "block";
            }
        });
        sel.focus();
    }

    async loadThemes() {
        const container = this.getThemesContainer();
        if (container) {
            container.innerHTML = `<div class="empty-state-text"><i class="fa-solid fa-spinner fa-spin"></i> Carregando temas...</div>`;
        }
        try {
            const data = await CapIAuAPI.fetchThemes(STATE.currentProjectId);
            this.allThemes = data.themes || [];
            this.renderThemesList();
        } catch (e) {
            const curContainer = this.getThemesContainer();
            if (curContainer) {
                curContainer.innerHTML = `<div class="empty-state-text">Erro ao carregar temas.</div>`;
            }
        }
    }

    renderThemesList() {
        const container = this.getThemesContainer();
        if (!container) return;
        container.innerHTML = "";
        const themes = this.allThemes || [];
        
        const searchInput = getActiveElement("library-search-input");
        // Aba destacada numa janela (F5b) usa a busca própria dela.
        const query = window.dockTabSearchQuery?.("tab-themes") ?? (searchInput ? searchInput.value.trim() : "");
        
        let filtered = themes;
        if (query) {
            const ast = parseQuery(query);
            if (ast) {
                filtered = themes.filter(t => evaluateAST(ast, t, "tab-themes"));
            }
        }
        
        if (filtered.length === 0) {
            container.innerHTML = `
                <div style="color:var(--text-muted); font-size:var(--fs-11); padding:var(--sp-12); text-align:center;">
                    Nenhum tema encontrado.
                </div>
            `;
            return;
        }

        const doc = container.ownerDocument || document;
        
        filtered.forEach(t => {
            const card = doc.createElement("div");
            card.className = "media-card";
            card.style.flexDirection = "column";
            card.style.alignItems = "flex-start";
            card.style.gap = "6px";
            card.style.padding = "12px";

            const segmentsBadge = t.segments_count
                ? `<span style="font-size: var(--fs-9); color: var(--color-emerald); background: var(--t-tint-2, rgba(16,185,129,0.1)); border: 1px solid var(--t-line-strong, rgba(16,185,129,0.25)); border-radius: 10px; padding: var(--sp-1) var(--sp-6); font-weight: 600;">${t.segments_count} trechos</span>`
                : "";

            const fixado = !!t.pinned;
            const tituloSeguro = this.escapeHtml(t.title);
            card.dataset.themeId = t.id;
            card.innerHTML = `
                <h4 class="theme-card-title" style="color: var(--accent); margin: 0; font-size: var(--fs-12); font-weight: 600; display:flex; align-items:center; gap:var(--sp-6); width: 100%;"><i class="fa-solid ${fixado ? "fa-thumbtack" : "fa-brain"}" ${fixado ? 'title="Tema fixado: o agrupamento por IA não muda o nome, a descrição nem o centro dele."' : ""}></i> <span class="theme-card-title-text" style="flex:1;">${tituloSeguro}</span> ${segmentsBadge}</h4>
                <p style="font-size: var(--fs-11); color: var(--text-secondary); margin: 0; line-height: 1.4; text-align: left;">${this.escapeHtml(t.description || "")}</p>
                <div style="display:flex; gap:var(--sp-6); margin-top:var(--sp-6); width: 100%; flex-wrap: wrap;">
                    ${t.segments_count ? `<button class="btn-secondary btn-theme-segments" style="padding: var(--sp-4) var(--sp-8); font-size: var(--fs-9); height: 22px; display: flex; align-items: center; gap: var(--sp-4); border-radius: 4px; cursor: pointer; color: var(--color-emerald); border: 1px solid var(--t-line-strong, rgba(16,185,129,0.3)); background: var(--t-tint-1, rgba(16,185,129,0.06));" data-theme-id="${t.id}">
                        <i class="fa-solid fa-clock"></i> Ver Trechos
                    </button>` : ""}
                    <button class="btn-primary btn-theme-search" style="padding: var(--sp-4) var(--sp-8); font-size: var(--fs-9); height: 22px; display: flex; align-items: center; gap: var(--sp-4); border-radius: 4px; cursor: pointer; border: none;" data-title="${this.atributoSeguro(t.title)}">
                        <i class="fa-solid fa-magnifying-glass"></i> Buscar Cortes
                    </button>
                    <button class="btn-secondary btn-theme-chat" style="padding: var(--sp-4) var(--sp-8); font-size: var(--fs-9); height: 22px; display: flex; align-items: center; gap: var(--sp-4); border-radius: 4px; cursor: pointer; color: var(--text-primary); border: none;" data-title="${this.atributoSeguro(t.title)}">
                        <i class="fa-solid fa-comments"></i> Perguntar IA
                    </button>
                </div>
                <div class="theme-card-manage" style="display:flex; gap:var(--sp-6); width: 100%; flex-wrap: wrap;">
                    <button class="btn-secondary btn-theme-pin" aria-pressed="${fixado}" title="${fixado ? "Soltar o tema: o próximo agrupamento volta a poder ajustá-lo." : "Fixar o tema: o agrupamento por IA não muda o nome, a descrição nem o centro dele."}" style="padding: var(--sp-4) var(--sp-8); font-size: var(--fs-9); height: 22px; display: flex; align-items: center; gap: var(--sp-4); border-radius: 4px; cursor: pointer; border: 1px solid var(--border-glass); color: ${fixado ? "var(--accent)" : "var(--text-primary)"};">
                        <i class="fa-solid fa-thumbtack"></i> ${fixado ? "Soltar" : "Fixar"}
                    </button>
                    <button class="btn-secondary btn-theme-rename" title="Trocar o nome do tema" style="padding: var(--sp-4) var(--sp-8); font-size: var(--fs-9); height: 22px; display: flex; align-items: center; gap: var(--sp-4); border-radius: 4px; cursor: pointer; border: 1px solid var(--border-glass); color: var(--text-primary);">
                        <i class="fa-solid fa-pen"></i> Renomear
                    </button>
                    ${filtered.length > 1 || themes.length > 1 ? `<button class="btn-secondary btn-theme-merge" title="Juntar este tema em outro: os trechos vão para o outro tema" style="padding: var(--sp-4) var(--sp-8); font-size: var(--fs-9); height: 22px; display: flex; align-items: center; gap: var(--sp-4); border-radius: 4px; cursor: pointer; border: 1px solid var(--border-glass); color: var(--text-primary);">
                        <i class="fa-solid fa-code-merge"></i> Juntar em…
                    </button>` : ""}
                </div>
                <div class="theme-card-editor" style="display:none; width: 100%; flex-direction: column; gap: var(--sp-4);"></div>
                <div class="theme-segments-list" style="display: none; width: 100%; margin-top: var(--sp-6); flex-direction: column; gap: var(--sp-4); max-height: 220px; overflow-y: auto;"></div>
            `;

            // Listener: expandir/recolher trechos do tema (com seek na mídia)
            const segmentsBtn = card.querySelector(".btn-theme-segments");
            if (segmentsBtn) {
                segmentsBtn.addEventListener("click", async (e) => {
                    e.stopPropagation();
                    const listEl = card.querySelector(".theme-segments-list");
                    if (listEl.style.display !== "none") {
                        listEl.style.display = "none";
                        return;
                    }
                    listEl.style.display = "flex";
                    listEl.innerHTML = `<span style="font-size: var(--fs-10); color: var(--text-muted);">Carregando trechos...</span>`;
                    try {
                        const data = await CapIAuAPI.fetchThemeSegments(t.id);
                        const segments = data.segments || [];
                        listEl.innerHTML = "";
                        if (segments.length === 0) {
                            listEl.innerHTML = `<span style="font-size: var(--fs-10); color: var(--text-muted);">Nenhum trecho registrado. Rode o agrupamento temático novamente.</span>`;
                            return;
                        }
                        segments.forEach(seg => {
                            const item = doc.createElement("div");
                            item.style.cssText = "display: flex; flex-direction: column; gap: 2px; padding: 6px 8px; background: rgba(255,255,255,0.03); border: 1px solid var(--border-glass); border-radius: 5px; cursor: pointer; transition: background 0.15s;";
                            const isPhoto = seg.photo_id !== null && seg.photo_id !== undefined;
                            const mediaLabel = isPhoto
                                ? `<i class="fa-solid fa-image"></i> ${seg.photo_filename || 'Foto ' + seg.photo_id}`
                                : `<i class="fa-solid fa-film"></i> ${seg.video_filename || 'Vídeo ' + seg.video_id} · ${formatTimecode(seg.start_time || 0).substring(3)}${seg.speaker_id ? ' · ' + seg.speaker_id : ''}`;
                            item.innerHTML = `
                                <span style="font-size: var(--fs-9); font-weight: 700; color: var(--accent);">${mediaLabel}</span>
                                <span style="font-size: var(--fs-10); color: var(--text-secondary); line-height: 1.35;">${(seg.text_excerpt || '').substring(0, 140)}${(seg.text_excerpt || '').length > 140 ? '…' : ''}</span>
                            `;
                            item.addEventListener("mouseenter", () => item.style.background = "rgba(6,182,212,0.08)");
                            item.addEventListener("mouseleave", () => item.style.background = "rgba(255,255,255,0.03)");
                            item.addEventListener("click", () => {
                                if (isPhoto) {
                                    const photo = STATE.allPhotos.find(p => p.id === seg.photo_id);
                                    if (photo && window.libraryManager) {
                                        STATE.currentPhotoList = STATE.allPhotos;
                                        STATE.currentPhotoIndex = STATE.allPhotos.indexOf(photo);
                                        window.libraryManager.openLightbox(photo);
                                    }
                                } else {
                                    const video = STATE.allVideos.find(v => v.id === seg.video_id);
                                    if (video) {
                                        STATE.activeVideo = video;
                                        setTimeout(() => {
                                            const player = getActiveElement("source-video");
                                            if (player) player.currentTime = seg.start_time || 0;
                                        }, 350);
                                    }
                                }
                            });
                            listEl.appendChild(item);
                        });
                    } catch (err) {
                        listEl.innerHTML = `<span style="font-size: var(--fs-10); color: var(--color-rose);">Erro ao carregar trechos.</span>`;
                    }
                });
            }

            // Cuidar do tema pela tela (item 21): fixar, renomear, juntar
            card.querySelector(".btn-theme-pin").addEventListener("click", (e) => {
                e.stopPropagation();
                this.alternarTemaFixado(t, e.currentTarget);
            });
            card.querySelector(".btn-theme-rename").addEventListener("click", (e) => {
                e.stopPropagation();
                this.abrirRenomearTema(t, card);
            });
            const mergeBtn = card.querySelector(".btn-theme-merge");
            if (mergeBtn) {
                mergeBtn.addEventListener("click", (e) => {
                    e.stopPropagation();
                    this.abrirJuntarTema(t, card, themes);
                });
            }

            // Listeners
            const searchBtn = card.querySelector(".btn-theme-search");
            searchBtn.addEventListener("click", (e) => {
                e.stopPropagation();
                const title = searchBtn.getAttribute("data-title");
                const searchInput = document.getElementById("semantic-search-input");
                const filterSelect = document.getElementById("search-filter");
                if (searchInput) {
                    searchInput.value = title;
                    if (filterSelect) filterSelect.value = ""; // todas as mídias
                    window.runSemanticSearch();
                }
            });
            
            const chatBtn = card.querySelector(".btn-theme-chat");
            chatBtn.addEventListener("click", (e) => {
                e.stopPropagation();
                const title = chatBtn.getAttribute("data-title");
                
                // Alternar para aba do chat
                const btnTabChat = document.getElementById("btn-tab-chat");
                if (btnTabChat) {
                    btnTabChat.click();
                }
                
                // Preencher input do chat e disparar
                setTimeout(() => {
                    const chatTextarea = document.getElementById("chat-input-textarea");
                    const chatSendBtn = document.getElementById("chat-send-btn");
                    if (chatTextarea && chatSendBtn) {
                        chatTextarea.value = `Quais mídias e reflexões temos relacionadas ao tema '${title}'?`;
                        chatSendBtn.click();
                    }
                }, 100);
            });
            
            this.themesContainer.appendChild(card);
        });
    }

    renderTimeline(cuts) {
        if (this.timelineRenderer) {
            this.timelineRenderer.requestRedraw();
        }
    }

    async saveActiveTimeline(anchorEl = null) {
        const target = anchorEl || getActiveElement("btn-save-timeline") || null;
        if (window.sequenceTabsManager && typeof window.sequenceTabsManager.saveSequenceToDb === "function") {
            const activeSeq = window.SEQUENCE_MANAGER?.getActiveSequence?.();
            if (!activeSeq?.dbId && STATE.activeTimelineCuts.length === 0) {
                if (typeof window.showToast === "function") {
                    window.showToast("A timeline está vazia.", "warning", target);
                } else {
                    alert("A timeline está vazia.");
                }
                return;
            }
            const promptName = !activeSeq?.dbId;
            await window.sequenceTabsManager.saveSequenceToDb(null, { promptName, forceNew: false, anchorEl: target });
            return;
        }
        if (STATE.activeTimelineCuts.length === 0) {
            if (typeof window.showToast === "function") {
                window.showToast("A timeline está vazia.", "warning", target);
            } else {
                alert("A timeline está vazia.");
            }
            return;
        }
        const name = await (window.showPromptDialog || showPromptDialog)({
            targetEl: target,
            title: "Salvar Versão da Timeline",
            message: "Digite um nome para esta versão da timeline:",
            defaultValue: "Versão 1 - Rascunho",
            confirmText: "Salvar Versão"
        });
        if (!name || !name.trim()) return;

        try {
            const fps = TIMELINE_STATE.fps || 24;
            const cuts = cortesParaSalvar(STATE.activeTimelineCuts, fps);
            const tracks = TIMELINE_STATE.serializeTracks();
            const width = TIMELINE_STATE.width || 1920;
            const height = TIMELINE_STATE.height || 1080;
            await CapIAuAPI.saveTimeline(STATE.currentProjectId, name.trim(), "Corte criado no editor", cuts, tracks, fps, width, height);
            if (typeof window.showToast === "function") {
                window.showToast(`Timeline "${name.trim()}" salva com sucesso!`, "success", target);
            }
        } catch (e) {
            if (typeof window.showToast === "function") {
                window.showToast("Erro ao salvar timeline: " + (e.message || ""), "warning", target);
            }
        }
    }

    // Dicas por formato, exibidas no diálogo. O EDL merece aviso próprio: o exportador
    // achata multipista em trilha única, então J/L-cuts montados em V1/V2 se perdem.
    static get EXPORT_FORMAT_HINTS() {
        return {
            otio: "O Kdenlive 25.04 ou mais recente abre este arquivo diretamente, sem conversão (grava SRT ao lado se houver legendas).",
            xml:  "XML no padrão Final Cut Pro 7, importado por Premiere, Resolve e Final Cut (grava SRT ao lado se houver legendas).",
            edl:  "⚠️ O EDL é achatado em pista única: timelines com V1/V2 ou A1/A2 perdem a separação de trilhas.",
            srt:  "Legendas SubRip (.srt) geradas pelo servidor, com opção CC/LSE ([Nome] e sons).",
            vtt:  "Legendas WebVTT (.vtt) com escapes seguros e suporte opcional a tempo por palavra.",
            ass:  "Legendas ASS (.ass) estilizadas, sem fade automático, com tags \\k para modo karaokê.",
            srv3: "Legendas YouTube SRV3 (.srv3 / timedtext format 3) com desvio automático de GCs e Libras.",
            dcp_srt: "SRT retemporizado quadro a quadro para cinema/DCP (ex.: 23,976 → 24 fps).",
            smpte_xml: "XML SMPTE ST 428-7 pronto para importar no DCP-o-matic (padrão atual de cinema).",
            interop_xml: "XML CineCanvas (Interop, ticks de 4 ms) para servidores antigos de cinema.",
            revisao_md: "Checklist REVISAO.md apenas com legendas pendentes (ESCUTAR, CONFIRMAR e avisos)."
        };
    }

    async exportTimeline() {
        // Abre o diálogo em vez de exportar direto. Antes daqui saía um prompt() pedindo
        // para DIGITAR o formato; depois passou a usar um <select> invisível (opacity: 0)
        // na barra — nos dois casos o usuário não via qual timeline sairia, e exportar a
        // errada era silencioso (relatado em 18/08: exportou uma antiga achando ser a da tela).
        if (!this.exportModal) return;

        this.exportTimelines = [];
        this.exportListEl.innerHTML = '<p style="font-size:var(--fs-11);color:var(--text-secondary);margin:0;">Carregando…</p>';
        this.exportModal.classList.add("active");

        try {
            const timelines = await CapIAuAPI.fetchTimelines(STATE.currentProjectId);
            this.exportTimelines = timelines || [];
            this.renderExportTimelineList();
        } catch (e) {
            this.exportListEl.innerHTML = '<p style="font-size:var(--fs-11);color:#ef4444;margin:0;">Falha ao carregar as timelines do projeto.</p>';
            this.updateExportHint();
        }
    }

    renderExportTimelineList() {
        if (!this.exportListEl) return;

        if (this.exportTimelines.length === 0) {
            this.exportListEl.innerHTML =
                '<p style="font-size:var(--fs-11);color:var(--text-secondary);margin:0;">Nenhuma timeline salva neste projeto. Salve a timeline antes de exportar.</p>';
            this.updateExportHint();
            return;
        }

        this.exportListEl.innerHTML = "";
        const activeDbId = (TIMELINE_STATE && TIMELINE_STATE.dbId) ? Number(TIMELINE_STATE.dbId) : null;
        const preferredIdx = activeDbId
            ? this.exportTimelines.findIndex(t => Number(t.id) === activeDbId)
            : -1;
        const defaultCheckedIdx = preferredIdx >= 0 ? preferredIdx : 0;
        this.exportTimelines.forEach((tl, idx) => {
            const clipes = Number(tl.clip_count || 0);
            const data = (tl.created_at || "").slice(0, 16).replace("T", " ");

            const linha = document.createElement("label");
            linha.style.cssText =
                "display:flex;align-items:center;gap:10px;padding:7px 9px;border-radius:5px;cursor:pointer;" +
                "border:1px solid transparent;transition:background .15s;";
            linha.addEventListener("mouseenter", () => { linha.style.background = "rgba(255,255,255,0.05)"; });
            linha.addEventListener("mouseleave", () => { linha.style.background = "transparent"; });

            const radio = document.createElement("input");
            radio.type = "radio";
            radio.name = "export-timeline-pick";
            radio.value = String(tl.id);
            radio.checked = idx === defaultCheckedIdx;
            radio.style.cssText = "accent-color: var(--accent); cursor: pointer;";
            radio.addEventListener("change", () => this.updateExportHint());

            const texto = document.createElement("div");
            texto.style.cssText = "display:flex;flex-direction:column;gap:2px;min-width:0;";
            texto.innerHTML =
                `<span style="font-size:var(--fs-12);color:var(--text-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${this.escapeHtml(tl.name || "(sem nome)")}</span>` +
                `<span style="font-size:var(--fs-10);color:var(--text-secondary);">${clipes} clipe${clipes === 1 ? "" : "s"} &middot; criada em ${data}</span>`;

            linha.appendChild(radio);
            linha.appendChild(texto);
            this.exportListEl.appendChild(linha);
        });

        this.updateExportHint();
    }

    escapeHtml(txt) {
        const d = document.createElement("div");
        d.textContent = String(txt);
        return d.innerHTML;
    }

    getSelectedExportTimeline() {
        const marcado = this.exportListEl
            ? this.exportListEl.querySelector('input[name="export-timeline-pick"]:checked')
            : null;
        if (!marcado) return null;
        return this.exportTimelines.find(t => String(t.id) === marcado.value) || null;
    }

    updateExportHint() {
        const formato = this.exportFormatChoice ? this.exportFormatChoice.value : "otio";
        if (this.exportFormatHint) {
            this.exportFormatHint.textContent = PanelsManager.EXPORT_FORMAT_HINTS[formato] || "";
        }
        const subOpts = document.getElementById("export-subtitle-options");
        if (subOpts) {
            const subFmts = ["srt", "vtt", "ass", "srv3", "dcp_srt", "smpte_xml", "interop_xml", "revisao_md"];
            subOpts.style.display = subFmts.includes(formato) ? "flex" : "none";
        }

        const tl = this.getSelectedExportTimeline();
        const clipes = tl ? Number(tl.clip_count || 0) : 0;
        const activeDbId = (TIMELINE_STATE && TIMELINE_STATE.dbId !== undefined && TIMELINE_STATE.dbId !== null)
            ? Number(TIMELINE_STATE.dbId)
            : null;
        const ehTimelineAtiva = Boolean(tl && activeDbId !== null && Number(tl.id) === activeDbId);
        const cutsTela = Array.isArray(STATE.activeTimelineCuts) ? STATE.activeTimelineCuts : [];
        const suja = Boolean(TIMELINE_STATE && TIMELINE_STATE.isDirty);
        const diferencaClipes = ehTimelineAtiva && cutsTela.length !== clipes;
        const temContagemLegDb = tl && tl.subtitle_count !== undefined && tl.subtitle_count !== null && Number.isFinite(Number(tl.subtitle_count));
        const legendasTela = cutsTela.filter(c => c && c.type === "text" && c.legenda).length;
        const diferencaLegendas = ehTimelineAtiva && temContagemLegDb && legendasTela !== Number(tl.subtitle_count);

        if (this.exportWarning) {
            if (tl && clipes === 0) {
                if (ehTimelineAtiva && (suja || cutsTela.length > 0)) {
                    this.exportWarning.textContent =
                        `A timeline "${tl.name}" ainda não tem clipes salvos no banco (${cutsTela.length} clipe${cutsTela.length === 1 ? "" : "s"} na tela sem salvar). Salve a timeline antes de exportar para incluir as alterações.`;
                } else {
                    this.exportWarning.textContent =
                        `A timeline "${tl.name}" não tem nenhum clipe salvo. O arquivo exportado abrirá vazio no editor.`;
                }
                this.exportWarning.style.display = "block";
            } else if (ehTimelineAtiva && (suja || diferencaClipes || diferencaLegendas)) {
                const detalhes = [];
                if (diferencaClipes) {
                    detalhes.push(`${cutsTela.length} clipe${cutsTela.length === 1 ? "" : "s"} na tela vs. ${clipes} salvo${clipes === 1 ? "" : "s"} no banco`);
                }
                if (diferencaLegendas) {
                    detalhes.push(`${legendasTela} legenda${legendasTela === 1 ? "" : "s"} na tela vs. ${Number(tl.subtitle_count)} no banco`);
                }
                const sufixo = detalhes.length ? ` (${detalhes.join("; ")})` : "";
                this.exportWarning.textContent =
                    `A timeline "${tl.name}" tem alterações não salvas na tela${sufixo}. A exportação lê a última versão salva no banco — salve a timeline antes de exportar.`;
                this.exportWarning.style.display = "block";
            } else {
                this.exportWarning.style.display = "none";
            }
        }

        if (this.btnConfirmExport) {
            this.btnConfirmExport.disabled = !tl;
            this.btnConfirmExport.style.opacity = tl ? "1" : "0.5";
            this.btnConfirmExport.style.cursor = tl ? "pointer" : "not-allowed";
        }
    }

    closeExportModal() {
        if (this.exportModal) this.exportModal.classList.remove("active");
    }

    confirmExport() {
        const tl = this.getSelectedExportTimeline();
        if (!tl) return;

        const FORMATOS = ["otio", "xml", "edl", "srt", "vtt", "ass", "srv3", "dcp_srt", "smpte_xml", "interop_xml", "revisao_md"];
        const FORMATOS_LEGENDA = ["srt", "vtt", "ass", "srv3", "dcp_srt", "smpte_xml", "interop_xml", "revisao_md"];
        const formato = this.exportFormatChoice ? this.exportFormatChoice.value : "otio";
        if (!FORMATOS.includes(formato)) {
            alert("Formato de exportação inválido.");
            return;
        }

        try {
            const params = new URLSearchParams();
            if (FORMATOS_LEGENDA.includes(formato)) {
                const chkSomente = document.getElementById("chk-export-somente-legendas");
                const chkCc = document.getElementById("chk-export-legendas-cc");
                if (chkSomente) params.set("somente_legendas", chkSomente.checked ? "true" : "false");
                if (chkCc && chkCc.checked) params.set("cc", "true");
            } else {
                const chkProxies = document.getElementById("chk-export-timeline-proxies");
                if (chkProxies && chkProxies.checked) params.set("use_proxies", "true");
            }
            const qs = params.toString();
            const query = qs ? `?${qs}` : "";
            window.open(`/api/timeline/${tl.id}/export/${formato}${query}`, "_blank");
            this.closeExportModal();
        } catch (e) {
            alert("Falha ao exportar arquivo de timeline.");
        }
    }

    async refreshTasks() {
        if (this.tasksContainer) {
            try {
                const tasks = await CapIAuAPI.fetchConversions();
                this.renderTasks(tasks);
            } catch (e) {}
        }
    }

    // Fila de Conversão (Tasks Progress loop)
    startTasksProgressLoop() {
        // Agenda o próximo ciclo só depois que o anterior termina. Com setInterval,
        // um servidor lento fazia os pedidos se acumularem em vez de se substituírem,
        // até travar a tela de vez (medido em 15/07 durante o E1.T5).
        const tick = async () => {
            if (this.tasksContainer) {
                try {
                    const tasks = await CapIAuAPI.fetchConversions();
                    this.renderTasks(tasks);
                } catch (e) {
                    // Falha silenciosa de polling offline
                }
            }
            setTimeout(tick, 2500);
        };
        tick();
    }

    renderTasks(tasks) {
        this._lastTasks = tasks;
        const taskKeys = Object.keys(tasks);

        // Log de mudanças de estado das tarefas
        taskKeys.forEach(key => {
            const currentTask = tasks[key];
            const prevTask = this.lastTasksState[key];
            
            if (!prevTask) {
                let taskType = currentTask.type || 'proxy';
                let msg = `Tarefa iniciada - ID: ${key} (${taskType.toUpperCase()})`;
                if (key.startsWith('recover-faces-')) msg = `Tarefa iniciada - Recuperação de rostos do projeto`;
                else if (currentTask.type === 'enrich') msg = `Tarefa iniciada - Sincronização de descrições do projeto`;
                
                if (window.logManager) {
                    window.logManager.log("Tasks", msg, "INFO");
                }
            } else if (prevTask.status !== currentTask.status) {
                let taskType = currentTask.type || 'proxy';
                let level = "INFO";
                let msg = `Tarefa ID: ${key} (${taskType.toUpperCase()}) mudou para status: ${currentTask.status.toUpperCase()}`;
                
                if (currentTask.status === "finished") {
                    level = "INFO";
                    msg = `Tarefa concluída com sucesso - ID: ${key} (${taskType.toUpperCase()})`;
                    if (currentTask.type === "proxy_cor") {
                        Promise.resolve(window.libraryInstance?.reloadData?.())
                            .finally(() => window.SEQUENCE_INDEX?.render?.({ force: true }));
                    }
                } else if (currentTask.status === "failed") {
                    level = "ERROR";
                    msg = `Tarefa falhou - ID: ${key} (${taskType.toUpperCase()})`;
                }
                
                if (window.logManager) {
                    window.logManager.log("Tasks", msg, level);
                }
            }
        });

        // Limpa tarefas que foram removidas
        Object.keys(this.lastTasksState).forEach(key => {
            if (!tasks[key]) {
                if (this._renderedTaskKeys) this._renderedTaskKeys.delete(key);
                const lastTask = this.lastTasksState[key];
                if (lastTask.status !== "finished" && lastTask.status !== "failed") {
                    if (window.logManager) {
                        window.logManager.log("Tasks", `Tarefa ID: ${key} encerrada.`, "INFO");
                    }
                }
            }
        });

        this.lastTasksState = JSON.parse(JSON.stringify(tasks));

        // Atualiza estado visual do botão de sincronização de descrições (btn-sync-enrich)
        const hasActiveEnrich = taskKeys.some(k => (k.startsWith("enrich") || tasks[k].type === "enrich") && tasks[k].status === "running");
        const btnSyncEnrich = document.getElementById("btn-sync-enrich");
        if (btnSyncEnrich) {
            if (hasActiveEnrich) {
                btnSyncEnrich.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Sincronizando... (Clique p/ Parar)';
                btnSyncEnrich.style.background = 'linear-gradient(135deg, #e11d48, #be123c)';   // parar: rosa, com qualquer cor de interação
                btnSyncEnrich.style.color = '#fff';
                btnSyncEnrich.title = 'Clique para cancelar a sincronização de descrições';
                btnSyncEnrich.setAttribute('data-sync-active', 'true');
            } else {
                btnSyncEnrich.innerHTML = '<i class="fa-solid fa-arrows-rotate"></i> Sincronizar Nomes nas Descrições';
                btnSyncEnrich.style.background = '';   // volta ao primário (--primary-bg no HTML)
                btnSyncEnrich.style.color = '';
                btnSyncEnrich.title = '';
                btnSyncEnrich.removeAttribute('data-sync-active');
            }
        }

        const feed = this.tasksFeed || this.tasksContainer;
        if (!feed) return;

        if (taskKeys.length === 0) {
            if (!feed.querySelector(".empty-state-text")) {
                feed.innerHTML = `<div class="empty-state-text">Nenhuma conversão de proxy ou análise ativa no momento.</div>`;
            }
            return;
        }

        const empty = feed.querySelector(".empty-state-text");
        if (empty) empty.remove();

        // Remove cards de tarefas que não existem mais
        feed.querySelectorAll("[data-task-key]").forEach(el => {
            if (!tasks[el.dataset.taskKey]) el.remove();
        });

        const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
        const showThumbs = this.tasksShowThumbs;
        const compact = this.tasksCompact;

        if (!this.expandedTaskKeys) {
            this.expandedTaskKeys = new Set();
        }
        if (!this._renderedTaskKeys) {
            this._renderedTaskKeys = new Set();
        }

        const formatLogLines = (logArray) => {
            if (!logArray || logArray.length === 0) {
                return `<div class="task-log-line" style="opacity: 0.45; font-style: italic;">[Aguardando registros de log em tempo real...]</div>`;
            }
            return logArray.map(line => {
                const escLine = esc(line);
                let cls = "task-log-line";
                if (line.includes("[ERROR]") || line.includes("[FAIL]")) cls += " task-log-line-error";
                else if (line.includes("[WARN]")) cls += " task-log-line-warn";
                else if (line.includes("[LLM]")) cls += " task-log-line-llm";
                else if (line.includes("[ENRICH]") || line.includes("[SUCCESS]") || line.includes("[FINISHED]")) cls += " task-log-line-success";
                else if (line.includes("[SCAN]") || line.includes("[PHOTO]") || line.includes("[VIDEO]")) cls += " task-log-line-scan";
                else if (line.includes("[INIT]")) cls += " task-log-line-init";
                else if (line.includes("[FRAME]")) cls += " task-log-line-frame";
                else cls += " task-log-line-info";
                return `<div class="${cls}">${escLine}</div>`;
            }).join('');
        };

        taskKeys.forEach((key, index) => {
            const t = tasks[key];
            const isFinished = t.status === "finished";
            const isFailed = t.status === "failed";
            const isCancelled = t.status === "cancelled";
            const isProxy = !isNaN(Number(key));
            const isThumbs = key.startsWith("thumbs-");
            
            const isCancellable = !isFinished && !isFailed && !isCancelled;
            const isPauseable = isThumbs && t.status === "running";
            const isResumable = isThumbs && (t.status === "paused" || t.status === "cancelled" || t.status === "failed");
            const isDismissable = isFinished || isCancelled || isFailed || isThumbs;

            const logs = Array.isArray(t.logs) ? t.logs : [];
            const isExpanded = this.expandedTaskKeys.has(key);
            const logCountBadge = logs.length > 0 ? `<span class="task-log-badge">${logs.length}</span>` : "";

            const media = this._resolveTaskMedia(key, t);
            const typeHint = String(t.type || "proxy").toUpperCase();
            const pct = Math.round(Number(t.percent) || 0);
            const title = esc(media.title);

            // Montagem das ações de forma sutil (Design System Flat - sem box e line icon)
            let actionsHtml = "";
            actionsHtml += `<button class="btn-task-action btn-toggle-task-log ${isExpanded ? 'active' : ''}" data-id="${key}" title="Alternar Console Log (CMD)"><i class="fa-solid fa-terminal"></i>${logCountBadge}</button>`;

            if (isPauseable) {
                actionsHtml += `<button class="btn-task-action btn-pause-task" data-id="${key}" title="Pausar Geração de Miniaturas"><i class="fa-solid fa-pause"></i></button>`;
            } else if (isResumable) {
                actionsHtml += `<button class="btn-task-action btn-resume-task" data-id="${key}" title="Retomar Geração de Miniaturas"><i class="fa-solid fa-play"></i></button>`;
            }
            if (isCancellable) {
                actionsHtml += `<button class="btn-task-action btn-cancel-task" data-id="${key}" title="Cancelar Tarefa"><i class="fa-solid fa-xmark"></i></button>`;
            }
            if (isDismissable) {
                actionsHtml += `<button class="btn-task-action btn-dismiss-task" data-id="${key}" title="Remover da Lista de Tarefas"><i class="fa-solid fa-trash-can"></i></button>`;
            }

            let existingItem = feed.querySelector(`[data-task-key="${key}"]`);

            // Verifica se o item existente está em conformidade com o layout (compacto vs cartão) e miniaturas atuais
            const isRowLayout = existingItem && existingItem.classList.contains("task-row");
            const isCardLayout = existingItem && existingItem.classList.contains("task-progress-card");
            const layoutMatches = compact ? isRowLayout : isCardLayout;

            const hasThumb = existingItem && (compact
                ? !!existingItem.querySelector(".task-row-thumb, .task-row-icon")
                : !!existingItem.querySelector(".task-thumb"));
            const expectedThumb = compact ? showThumbs : (showThumbs && !!media.thumbUrl);
            const thumbMatches = (hasThumb === expectedThumb);

            if (existingItem && layoutMatches && thumbMatches) {
                // Atualização in-place suave sem recriar o DOM
                const fill = existingItem.querySelector(".progress-bar-fill") || existingItem.querySelector(".task-row-bar-fill");
                if (fill) fill.style.width = `${pct}%`;

                const pctSpan = existingItem.querySelector(".task-percent");
                if (pctSpan) pctSpan.textContent = `${typeHint} · ${pct}%`;
                const rowPctSpan = existingItem.querySelector(".task-row-pct");
                if (rowPctSpan) rowPctSpan.textContent = `${pct}%`;

                const barContainer = existingItem.querySelector(".progress-bar-container") || existingItem.querySelector(".task-row-bar");
                if (barContainer) barContainer.setAttribute("data-tooltip", `Progresso: ${pct}% (${typeHint})`);

                const statusBadge = existingItem.querySelector(".task-status");
                if (statusBadge) {
                    statusBadge.className = `task-status status-${t.status}`;
                    statusBadge.textContent = t.status.toUpperCase();
                }
                const dot = existingItem.querySelector(".task-row-dot");
                if (dot) dot.className = `task-row-dot status-${t.status}`;

                // Atualiza botões de ação se o status da tarefa mudou
                const actionsContainer = existingItem.querySelector(".task-card-actions") || existingItem.querySelector(".task-row-actions");
                if (actionsContainer && actionsContainer.dataset.lastStatus !== t.status) {
                    actionsContainer.dataset.lastStatus = t.status;
                    actionsContainer.innerHTML = actionsHtml;
                    this._bindTaskEvents(existingItem, key, t, media, title);
                }

                const badge = existingItem.querySelector(".task-log-badge");
                if (badge && logs.length > 0) badge.textContent = logs.length;

                const logBox = existingItem.querySelector(`#task-log-box-${key}`);
                if (logBox && logs.length > 0) {
                    const formatted = formatLogLines(logs);
                    if (logBox.dataset.lastLogCount !== String(logs.length)) {
                        logBox.innerHTML = formatted;
                        logBox.dataset.lastLogCount = String(logs.length);
                        if (isExpanded) logBox.scrollTop = logBox.scrollHeight;
                    }
                }
                return;
            }

            // Miniatura (img com fallback: se falhar ao carregar, some e mostra o ícone)
            const thumbFull = (showThumbs && media.thumbUrl)
                ? `<img class="task-thumb" src="${media.thumbUrl}" alt="" loading="lazy" onerror="this.remove()">` : "";
            const thumbCompact = showThumbs
                ? (media.thumbUrl
                    ? `<img class="task-row-thumb" src="${media.thumbUrl}" alt="" loading="lazy" onerror="this.outerHTML='<span class=&quot;task-row-icon&quot;><i class=&quot;fa-solid ${media.icon}&quot;></i></span>'">`
                    : `<span class="task-row-icon"><i class="fa-solid ${media.icon}"></i></span>`)
                : `<span class="task-row-dot status-${t.status}"></span>`;

            const logDrawerHtml = `
                <div class="task-log-drawer ${isExpanded ? 'expanded' : ''}" id="task-log-drawer-${key}">
                    <div class="task-log-header">
                        <span class="task-log-header-title"><i class="fa-solid fa-terminal"></i> CONSOLE LOG (${logs.length} linhas)</span>
                        <span style="opacity: 0.6; font-size: var(--fs-9);">Estilo CMD · Tempo Real</span>
                    </div>
                    <pre class="task-log-box" id="task-log-box-${key}">${formatLogLines(logs)}</pre>
                </div>
            `;

            const item = document.createElement("div");
            item.dataset.taskKey = key;
            if (compact) {
                item.className = "task-row";
                item.style.flexDirection = "column";
                item.style.alignItems = "stretch";
                item.innerHTML = `
                    <div style="display: flex; align-items: center; width: 100%;">
                        ${thumbCompact}
                        <span class="task-row-title" title="${title} — ${typeHint} · ${esc(t.status)}">${title}</span>
                        <div class="task-row-bar" data-tooltip="Progresso: ${pct}% (${typeHint})"><div class="task-row-bar-fill" style="width:${pct}%"></div></div>
                        <span class="task-row-pct">${pct}%</span>
                        <div class="task-row-actions" data-last-status="${t.status}" style="display: flex; gap: var(--sp-4); align-items: center; margin-left: var(--sp-4);">
                            ${actionsHtml}
                        </div>
                    </div>
                    ${logDrawerHtml}
                `;
            } else {
                item.className = "task-progress-card";
                item.innerHTML = `
                    ${thumbFull}
                    <div class="task-info">
                        <span class="task-title" title="${title}">${title}</span>
                        <span class="task-status status-${t.status}">${t.status.toUpperCase()}</span>
                    </div>
                    <div class="progress-bar-container" data-tooltip="Progresso: ${pct}% (${typeHint})">
                        <div class="progress-bar-fill" style="width: ${pct}%"></div>
                    </div>
                    <div class="task-actions">
                        <span class="task-percent">${typeHint} · ${pct}%</span>
                        <div class="task-card-actions" data-last-status="${t.status}" style="display: flex; gap: var(--sp-6); align-items: center;">
                            ${actionsHtml}
                        </div>
                    </div>
                    ${logDrawerHtml}
                `;
            }

            this._bindTaskEvents(item, key, t, media, title);

            if (existingItem) {
                existingItem.replaceWith(item);
            } else {
                // Aplica a animação pop-in mágica apenas UMA VEZ na criação inicial da tarefa
                if (!this._renderedTaskKeys.has(key)) {
                    item.classList.add("task-magical-pop-in");
                    item.style.animationDelay = `${index * 80}ms`;
                    this._renderedTaskKeys.add(key);
                }
                feed.appendChild(item);
            }

            // Auto-scroll se o log estiver aberto
            if (isExpanded) {
                const box = item.querySelector(`#task-log-box-${key}`);
                if (box) box.scrollTop = box.scrollHeight;
            }
        });
    }

    /** Associa todos os ouvintes de eventos a um card/linha de tarefa */
    _bindTaskEvents(item, key, t, media, title) {
        // Alternar visibilidade do Console Log (CMD)
        const toggleLogBtn = item.querySelector(".btn-toggle-task-log");
        if (toggleLogBtn) {
            toggleLogBtn.onclick = (e) => {
                e.stopPropagation();
                if (this.expandedTaskKeys.has(key)) {
                    this.expandedTaskKeys.delete(key);
                } else {
                    this.expandedTaskKeys.add(key);
                }
                const drawer = item.querySelector(`#task-log-drawer-${key}`);
                if (drawer) {
                    const nowExpanded = this.expandedTaskKeys.has(key);
                    drawer.classList.toggle("expanded", nowExpanded);
                    toggleLogBtn.classList.toggle("active", nowExpanded);
                    if (nowExpanded) {
                        const box = drawer.querySelector(".task-log-box");
                        if (box) box.scrollTop = box.scrollHeight;
                    }
                }
            };
        }

        // Pausar geração de miniaturas
        const pauseBtn = item.querySelector(".btn-pause-task");
        if (pauseBtn) {
            pauseBtn.onclick = async (e) => {
                e.stopPropagation();
                const videoId = key.startsWith("thumbs-") ? Number(key.split("thumbs-")[1]) : Number(key);
                try {
                    await CapIAuAPI.pauseThumbnails(videoId);
                    if (window.logManager) {
                        window.logManager.log("Tasks", `Solicitado pausa para miniaturas do vídeo ${videoId}`, "INFO");
                    }
                    await this.refreshTasks();
                } catch (err) {
                    alert("Falha ao pausar geração de miniaturas.");
                }
            };
        }

        // Retomar geração de miniaturas
        const resumeBtn = item.querySelector(".btn-resume-task");
        if (resumeBtn) {
            resumeBtn.onclick = async (e) => {
                e.stopPropagation();
                const videoId = key.startsWith("thumbs-") ? Number(key.split("thumbs-")[1]) : Number(key);
                try {
                    await CapIAuAPI.resumeThumbnails(videoId);
                    if (window.logManager) {
                        window.logManager.log("Tasks", `Solicitado retomada para miniaturas do vídeo ${videoId}`, "INFO");
                    }
                    await this.refreshTasks();
                } catch (err) {
                    alert("Falha ao retomar geração de miniaturas.");
                }
            };
        }

        // Cancelar tarefa
        const cancelBtn = item.querySelector(".btn-cancel-task");
        if (cancelBtn) {
            cancelBtn.onclick = async (e) => {
                e.stopPropagation();
                const isProxy = !isNaN(Number(key));
                if (key.startsWith("thumbs-")) {
                    const ok = await (window.showConfirmPopover || showConfirmPopover)({
                        targetEl: cancelBtn,
                        title: "Cancelar Miniaturas?",
                        message: "Deseja cancelar a geração de miniaturas para este vídeo?",
                        confirmText: "Cancelar Miniaturas",
                        danger: true
                    });
                    if (ok) {
                        const videoId = Number(key.split("thumbs-")[1]);
                        try {
                            await CapIAuAPI.cancelThumbnails(videoId);
                            if (window.logManager) {
                                window.logManager.log("Tasks", `Solicitado cancelamento de miniaturas do vídeo ${videoId}`, "INFO");
                            }
                            await this.refreshTasks();
                        } catch (err) {
                            if (window.showToast) window.showToast("Falha ao cancelar geração de miniaturas.", "error", cancelBtn);
                        }
                    }
                } else if (key.startsWith("enrich") || t.type === "enrich") {
                    const ok = await (window.showConfirmPopover || showConfirmPopover)({
                        targetEl: cancelBtn,
                        title: "Cancelar Sincronização?",
                        message: "Deseja cancelar a sincronização de descrições?",
                        confirmText: "Cancelar Sincronização",
                        danger: true
                    });
                    if (ok) {
                        try {
                            await CapIAuAPI.cancelTask(key);
                            if (window.showToast) window.showToast("Sincronização de descrições cancelada!", "info", cancelBtn);
                            if (window.logManager) {
                                window.logManager.log("Tasks", `Cancelada sincronização de descrições (${key})`, "WARN");
                            }
                            await this.refreshTasks();
                        } catch (err) {
                            if (window.showToast) window.showToast("Falha ao cancelar sincronização: " + err.message, "error", cancelBtn);
                        }
                    }
                } else if (isProxy || key.startsWith("vision-") || key.startsWith("proxy-") || !isNaN(Number(key))) {
                    const ok = await (window.showConfirmPopover || showConfirmPopover)({
                        targetEl: cancelBtn,
                        title: "Cancelar Processamento?",
                        message: "Deseja cancelar a análise ou processamento desta mídia?",
                        confirmText: "Cancelar Processamento",
                        danger: true
                    });
                    if (ok) {
                        try {
                            const videoId = Number(key.replace("vision-", "").replace("proxy-cor-", "").replace("proxy-", ""));
                            await CapIAuAPI.cancelConversion(videoId);
                            if (window.showToast) window.showToast(`Análise do vídeo #${videoId} cancelada!`, "info", cancelBtn);
                            if (window.libraryInstance) window.libraryInstance.reloadData();
                            await this.refreshTasks();
                        } catch (err) {
                            if (window.showToast) window.showToast("Falha ao cancelar tarefa: " + err.message, "error", cancelBtn);
                        }
                    }
                } else {
                    const ok = await (window.showConfirmPopover || showConfirmPopover)({
                        targetEl: cancelBtn,
                        title: "Cancelar Tarefa?",
                        message: `Cancelar a tarefa "${title}"?`,
                        confirmText: "Cancelar Tarefa",
                        danger: true
                    });
                    if (ok) {
                        try {
                            await CapIAuAPI.cancelTask(key);
                            if (window.showToast) window.showToast(`Tarefa "${title}" cancelada!`, "info", cancelBtn);
                            if (window.logManager) {
                                window.logManager.log("Tasks", `Tarefa ${key} cancelada pelo usuário`, "WARN");
                            }
                            await this.refreshTasks();
                        } catch (err) {
                            if (window.showToast) window.showToast("Falha ao cancelar tarefa: " + err.message, "error", cancelBtn);
                        }
                    }
                }
            };
        }

        // Remover/ocultar tarefa da lista
        const dismissBtn = item.querySelector(".btn-dismiss-task");
        if (dismissBtn) {
            dismissBtn.onclick = async (e) => {
                e.stopPropagation();
                try {
                    await CapIAuAPI.dismissTask(key);
                    item.remove();
                    if (window.logManager) {
                        window.logManager.log("Tasks", `Tarefa ${key} removida da lista`, "INFO");
                    }
                } catch (err) {
                    alert("Falha ao remover tarefa da lista.");
                }
            };
        }

        // Clique revela a mídia em 'Mídias' (qualquer status; só para vídeo/foto)
        if (media && (media.kind === "video" || media.kind === "photo")) {
            item.classList.add("task-card-clickable");
            item.title = "Clique para mostrar na biblioteca";
            item.onclick = (e) => {
                if (e.target.closest(".btn-task-action") || e.target.closest(".task-log-drawer")) return;
                const ok = media.kind === "photo"
                    ? (window.libraryManager && window.libraryManager.revealPhotoById(media.id))
                    : (window.libraryManager && window.libraryManager.revealVideoById(media.id));
                if (!ok) {
                    alert(media.kind === "photo"
                        ? "Foto correspondente não encontrada na biblioteca local."
                        : "Vídeo correspondente não encontrado na biblioteca local.");
                }
            };
        }
    }

    /** Sincroniza a geração de miniaturas com a adição/remoção de vídeos na timeline */
    syncTimelineVideoThumbnails(cuts) {
        const currentVideoIds = new Set(
            (cuts || [])
                .map(c => c.video_id)
                .filter(id => id !== null && id !== undefined)
        );

        if (!this.previousTimelineVideoIds) {
            this.previousTimelineVideoIds = new Set();
        }

        // 1. Vídeos removidos da timeline -> Cancelar geração de miniaturas automaticamente
        this.previousTimelineVideoIds.forEach(videoId => {
            if (!currentVideoIds.has(videoId)) {
                CapIAuAPI.cancelThumbnails(videoId).catch(() => {});
                if (window.logManager) {
                    window.logManager.log("Timeline", `Vídeo ID ${videoId} removido da timeline. Cancelando miniaturas.`, "INFO");
                }
            }
        });

        // 2. Vídeos adicionados à timeline -> Iniciar/Retomar geração de miniaturas automaticamente
        currentVideoIds.forEach(videoId => {
            if (!this.previousTimelineVideoIds.has(videoId)) {
                CapIAuAPI.resumeThumbnails(videoId).catch(() => {});
                if (window.logManager) {
                    window.logManager.log("Timeline", `Vídeo ID ${videoId} adicionado à timeline. Retomando miniaturas.`, "INFO");
                }
            }
        });

        this.previousTimelineVideoIds = currentVideoIds;
    }

    /** Resolve a mídia de uma tarefa: título amigável, miniatura e tipo (video/photo/other). */
    _resolveTaskMedia(key, t) {
        if (key.startsWith("photo-")) {
            const id = Number(key.split("photo-")[1]);
            const photo = (STATE.allPhotos || []).find(p => p.id === id);
            return {
                kind: "photo", id, icon: "fa-image",
                title: photo ? (photo.title || photo.filename || `Foto ${id}`) : `Foto ${id}`,
                thumbUrl: photo ? (photo.proxy_path || `/proxies/photos/proxy_photo_${id}.webp`) : `/proxies/photos/proxy_photo_${id}.webp`,
            };
        }
        if (key !== "" && !isNaN(Number(key))) {
            const id = Number(key);
            const video = (STATE.allVideos || []).find(v => v.id === id);
            const ver = video?._thumbVersion || video?.updated_at || "";
            const qs = ver ? `?v=${ver}` : "";
            return {
                kind: "video", id, icon: "fa-film",
                title: video ? (video.title || video.filename || `Vídeo ${id}`) : `Vídeo ${id}`,
                thumbUrl: `/api/video/${id}/thumbnail${qs}`,
            };
        }
        if (key.startsWith("thumbs-")) {
            const id = Number(key.split("thumbs-")[1]);
            const video = (STATE.allVideos || []).find(v => v.id === id);
            const ver = video?._thumbVersion || video?.updated_at || "";
            const qs = ver ? `?v=${ver}` : "";
            return {
                kind: "video", id, icon: "fa-images",
                title: video ? `Miniaturas: ${video.title || video.filename}` : `Miniaturas Vídeo ${id}`,
                thumbUrl: `/api/video/${id}/thumbnail${qs}`,
            };
        }
        if (key.startsWith("waveform-")) {
            const id = Number(key.split("waveform-")[1]);
            const video = (STATE.allVideos || []).find(v => v.id === id);
            const ver = video?._thumbVersion || video?.updated_at || "";
            const qs = ver ? `?v=${ver}` : "";
            return {
                kind: "video", id, icon: "fa-chart-simple",
                title: video ? `Waveform: ${video.title || video.filename}` : `Waveform Vídeo ${id}`,
                thumbUrl: `/api/video/${id}/thumbnail${qs}`,
            };
        }
        // Tarefas de projeto (sem mídia navegável). 'label' vem pronto de quem
        // publicou a tarefa (ex.: o worker de lote manda o nome do arquivo da vez).
        let title = t.label || `Tarefa (${t.type || "proxy"})`;
        let icon = "fa-gears";
        if (key === "lote-visao") { icon = "fa-list-check"; }
        else if (key.startsWith("recover-faces-")) { title = "Recuperação de Rostos (Projeto)"; icon = "fa-user-group"; }
        else if (key.startsWith("cluster-")) { title = "Clusterização de Temas (Projeto)"; icon = "fa-diagram-project"; }
        else if (key.startsWith("reindex")) { title = "Reindexação de Embeddings"; icon = "fa-database"; }
        else if (t.type === "enrich" || key.startsWith("enrich")) { title = "Sincronização de Descrições (Projeto)"; icon = "fa-wand-magic-sparkles"; }
        else if (t.type === "titles" || key.startsWith("titles")) { title = t.label || "Geração de Títulos IA (Projeto)"; icon = "fa-wand-magic-sparkles"; }
        else if (t.type === "waveforms" || key.startsWith("waveforms_proj_")) { title = t.label || "Geração de Waveforms (Projeto)"; icon = "fa-chart-simple"; }
        return { kind: "other", id: null, title, icon, thumbUrl: null };
    }

    showFloatingLinkButton(x, y, selectedText, timestamp, videoId, doc = document) {
        const oldBtn = doc.getElementById("floating-link-btn");
        if (oldBtn) oldBtn.remove();

        const btn = doc.createElement("button");
        btn.id = "floating-link-btn";
        btn.innerHTML = `<i class="fa-solid fa-link"></i> Vincular a Pessoa/Objeto`;
        btn.style.position = "fixed";
        btn.style.left = `${x}px`;
        btn.style.top = `${y - 40}px`;
        btn.style.zIndex = "1000";
        btn.style.background = "var(--accent)";
        btn.style.color = "#000";
        btn.style.border = "none";
        btn.style.padding = "6px 12px";
        btn.style.borderRadius = "20px";
        btn.style.fontSize = "var(--fs-11)";
        btn.style.fontWeight = "600";
        btn.style.cursor = "pointer";
        btn.style.boxShadow = "0 4px 10px rgba(0,0,0,0.5)";
        
        btn.style.pointerEvents = "auto";
        btn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            btn.remove();
            this.promptLinkText(selectedText, timestamp, videoId);
        });

        doc.body.appendChild(btn);

        const removeBtn = () => {
            btn.remove();
            doc.removeEventListener("mousedown", removeBtn);
        };
        setTimeout(() => {
            doc.addEventListener("mousedown", removeBtn);
        }, 100);
    }

    async promptLinkText(selectedText, timestamp, videoId) {
        let speakers = [];
        try {
            speakers = await CapIAuAPI.fetchProjectSpeakers(STATE.currentProjectId);
        } catch (err) {
            console.warn("Erro ao buscar pessoas/falantes existentes:", err);
        }

        const name = await showAnnotationModal(speakers, "");
        if (name) {
            const trimmedName = name.trim();
            if (trimmedName) {
                try {
                    const payload = {
                        project_id: STATE.currentProjectId,
                        video_id: videoId,
                        timestamp: timestamp,
                        bounding_box: [0, 0, 0, 0],
                        name: trimmedName,
                        text_to_replace: selectedText
                    };
                    
                    const res = await CapIAuAPI.addManualFace(payload);
                    if (res && res.status === "success") {
                        const visionData = await CapIAuAPI.fetchVideoVision(videoId, STATE.currentProjectId);
                        STATE.activeVisionFrames = visionData.frames || [];
                        
                        STATE.emit("videoFacesUpdated", videoId);
                    }
                } catch (err) {
                    console.error("Erro ao vincular texto:", err);
                    alert("Erro ao vincular texto.");
                }
            }
        }
    }

    async onAiPersonaSelect() {
        const selector = document.getElementById("select-ai-persona");
        if (!selector) return;

        const persona = selector.value;
        if (persona === "none") return;

        // Reseta o seletor para permitir cliques subsequentes
        selector.value = "none";
        this.runAiTimelineAnalysis(persona);
    }

    /**
     * Análise REAL de IA da timeline: envia o contexto atual (clipes, trilhas,
     * transcrições dos trechos e lacunas — montado no backend) e recebe sugestões
     * estruturadas que viram ghost clips na pista de IA.
     */
    async runAiTimelineAnalysis(persona) {
        const cuts = STATE.activeTimelineCuts;
        if (cuts.length === 0) {
            alert("A IA precisa de ao menos um clipe na timeline para analisar o contexto do corte!");
            return;
        }
        if (TIMELINE_STATE.aiAnalysisRunning) {
            alert("Já existe uma análise de IA em andamento. Aguarde a conclusão.");
            return;
        }

        const capsPersona = persona.toUpperCase().replace("_", " ");
        const timelinePanel = getActiveElement("timeline-panel");
        const headerTitle = timelinePanel ? timelinePanel.querySelector(".panel-header h3") : null;
        const originalTitleHTML = headerTitle ? headerTitle.innerHTML : "";

        if (headerTitle) {
            headerTitle.innerHTML = `<i class="fa-solid fa-circle-notch fa-spin" style="color: var(--accent);"></i> IA ${capsPersona} analisando o corte real...`;
        }
        TIMELINE_STATE.aiAnalysisRunning = true;
        this.timelineRenderer.requestRedraw();

        try {
            const fps = TIMELINE_STATE.fps || 24;
            const payload = {
                project_id: STATE.currentProjectId,
                persona: persona,
                fps: fps,
                brief: "",
                // Só clipes de vídeo: o áudio vinculado é derivado e pollui o contexto do LLM
                clips: cuts.filter(c => TIMELINE_STATE.trackKindOf(c.track) === "video").map(c => ({
                    id: String(c.id),
                    type: c.type || "video",
                    video_id: c.video_id ?? null,
                    photo_id: c.photo_id ?? null,
                    in_s: c.in,
                    out_s: c.out,
                    timeline_start_s: (c.timelineStartFrame || 0) / fps,
                    track: c.track
                })),
                tracks: TIMELINE_STATE.serializeTracks()
            };

            const res = await CapIAuAPI.aiSuggestTimeline(payload);

            if (res.error) {
                alert(`IA ${capsPersona}: ${res.error}`);
                return;
            }

            const suggestions = (res.suggestions || []).map(s => ({
                type: s.type || "video",
                video_id: s.video_id ?? null,
                photo_id: s.photo_id ?? null,
                in: s.in,
                out: s.out,
                timelineStartFrame: secondsToFrames(s.timeline_start_s || 0, fps),
                track: s.track,
                action: s.action,
                reason: s.reason,
                persona: s.persona,
                targetClipId: s.target_clip_id
            }));

            if (suggestions.length > 0) {
                TIMELINE_STATE.setGhostSuggestions(suggestions);
            } else {
                alert(`A IA ${capsPersona} analisou o corte e não propôs mudanças estruturais. Tente outra persona ou adicione mais material analisado à biblioteca.`);
            }
        } catch (err) {
            console.error("[AI TIMELINE] Falha na análise:", err);
            alert(`Erro ao consultar a IA ${capsPersona}: ${err.message}`);
        } finally {
            TIMELINE_STATE.aiAnalysisRunning = false;
            if (headerTitle) headerTitle.innerHTML = originalTitleHTML;
            this.timelineRenderer.requestRedraw();
        }
    }

    /**
     * Renderiza ou atualiza os cabeçalhos das pistas (nome, volume, mute, lock, remover)
     * na sidebar da timeline, espelhando TIMELINE_STATE.tracks.
     * Utiliza atualização in-place quando a lista de pistas não mudou, evitando reconstruções pesadas de DOM.
     */
    renderTrackHeaders(forceRebuild = false) {
        const container = getActiveElement("timeline-track-headers");
        if (!container) return;
        const doc = container.ownerDocument || document;
        let inner = container.querySelector("#timeline-track-headers-inner");

        const tracks = TIMELINE_STATE.tracks;
        const existingRows = inner ? Array.from(inner.children) : [];
        const canUpdateInPlace = !forceRebuild && inner && (inner.ownerDocument === doc) && existingRows.length === tracks.length && tracks.every((t, i) => {
            const row = existingRows[i];
            const wasHidden = row.classList.contains("restore-line");
            const isHidden = !!t.hidden;
            return row.dataset.trackId === String(t.id) && wasHidden === isHidden;
        });

        if (canUpdateInPlace) {
            tracks.forEach((track, i) => {
                const row = existingRows[i];
                if (track.hidden) return;
                if (this.editingTrackId && String(this.editingTrackId) === String(track.id)) return;
                const h = TIMELINE_STATE.trackHeight(track);
                const currentH = parseInt(row.style.height, 10);
                if (currentH !== h) {
                    row.style.height = `${h}px`;
                }
                const isCompact = h < 40;
                row.dataset.compact = isCompact ? "true" : "false";
                this.renderTrackRowContent(row, track, h);
            });
            inner.style.transform = `translateY(${-TIMELINE_STATE.scrollTop}px)`;
            return;
        }

        container.innerHTML = "";
        inner = doc.createElement("div");
        inner.id = "timeline-track-headers-inner";
        inner.style.cssText = "position: absolute; top: 0; left: 0; width: 100%; will-change: transform;";
        inner.style.transform = `translateY(${-TIMELINE_STATE.scrollTop}px)`;

        tracks.forEach(track => {
            const trackId = String(track.id);
            const h = TIMELINE_STATE.trackHeight(track);
            const row = doc.createElement("div");
            row.dataset.trackId = trackId;

            if (track.hidden) {
                row.className = "timeline-header-track restore-line";
                row.style.cssText = `height: 4px; border-bottom: 1px solid var(--t-line-strong, rgba(6, 182, 212, 0.3)); background: var(--t-tint-3, rgba(6, 182, 212, 0.15)); cursor: pointer; transition: background 0.2s, box-shadow 0.2s; position: relative; flex-shrink: 0;`;
                row.setAttribute("data-tooltip", `Expandir pista ${track.id} (${track.name})`);
                
                row.addEventListener("click", () => {
                    TIMELINE_STATE.toggleTrackVisibility(trackId);
                });
                
                row.addEventListener("mouseenter", () => {
                    row.style.background = "rgba(6, 182, 212, 0.85)";
                    row.style.boxShadow = "0 0 10px rgba(6, 182, 212, 0.6)";
                });
                row.addEventListener("mouseleave", () => {
                    row.style.background = "rgba(6, 182, 212, 0.15)";
                    row.style.boxShadow = "none";
                });
                
                inner.appendChild(row);
                return;
            }

            row.className = "timeline-header-track";
            row.dataset.compact = (h < 40) ? "true" : "false";
            row.style.cssText = `height: ${h}px; border-bottom: 1px solid var(--border-glass); box-sizing: border-box; display: flex; flex-direction: column; justify-content: center; padding: 4px 8px; font-size: var(--fs-10); font-weight: 700; color: var(--text-secondary); font-family: var(--font-heading); gap: 4px; overflow: hidden;`;

            row.addEventListener("mousedown", (e) => {
                if (e.target && e.target.closest && e.target.closest(".track-resize-handle")) return;
                if (track.kind !== "ai" && TIMELINE_STATE.selectedTrack !== trackId) {
                    TIMELINE_STATE.selectedTrack = trackId;
                    inner.querySelectorAll(".timeline-header-track").forEach(el => {
                        el.classList.toggle("track-active", el.dataset.trackId === trackId);
                    });
                }
            });

            this.renderTrackRowContent(row, track, h);

            // Alça de redimensionamento da altura individual desta pista (borda inferior)
            row.style.position = "relative";
            const resizeHandle = doc.createElement("div");
            resizeHandle.className = "track-resize-handle";

            let lastClickTime = 0;
            const resetTrackHeight = (e) => {
                if (e) {
                    e.preventDefault();
                    e.stopPropagation();
                }
                TIMELINE_STATE.resetTrackHeight(trackId);
            };

            resizeHandle.addEventListener("mousedown", (e) => {
                e.preventDefault();
                e.stopPropagation();
                const now = Date.now();
                if (now - lastClickTime < 380) {
                    lastClickTime = 0;
                    resetTrackHeight(e);
                    return;
                }
                lastClickTime = now;

                const currentDoc = resizeHandle.ownerDocument || document;
                const liveTrack = TIMELINE_STATE.getTrack(trackId) || track;
                const startY = e.clientY;
                const startH = TIMELINE_STATE.trackHeight(liveTrack);
                const currentScale = TIMELINE_STATE.trackHeightScale || 1.0;
                let isDragging = false;

                const onMove = (ev) => {
                    const delta = ev.clientY - startY;
                    if (!isDragging && Math.abs(delta) < 3) return;
                    if (!isDragging) {
                        isDragging = true;
                        currentDoc.body.classList.add("layout-resizing");
                    }
                    const nh = Math.min(240, Math.max(22, startH + delta));
                    const currentLiveTrack = TIMELINE_STATE.getTrack(trackId) || liveTrack;
                    currentLiveTrack.heightPx = Math.round(nh / currentScale);
                    row.style.height = `${nh}px`;
                    
                    const isCompact = nh < 40;
                    const wasCompact = row.dataset.compact === "true";
                    if (isCompact !== wasCompact) {
                        row.dataset.compact = isCompact ? "true" : "false";
                        this.renderTrackRowContent(row, currentLiveTrack, nh);
                    }

                    TIMELINE_STATE.clampScrollTop();
                    if (this.timelineRenderer) this.timelineRenderer.requestRedraw();
                };

                const onUp = () => {
                    currentDoc.body.classList.remove("layout-resizing");
                    currentDoc.removeEventListener("mousemove", onMove);
                    currentDoc.removeEventListener("mouseup", onUp);
                    if (isDragging) {
                        TIMELINE_STATE.clampScrollTop();
                        STATE.emit("timelineTracksChanged", TIMELINE_STATE.tracks);
                    }
                };
                currentDoc.addEventListener("mousemove", onMove);
                currentDoc.addEventListener("mouseup", onUp);
            });

            resizeHandle.addEventListener("dblclick", resetTrackHeight);
            row.appendChild(resizeHandle);

            inner.appendChild(row);
        });

        container.appendChild(inner);
    }

    /** Renderiza os botões e controles internos de uma linha de cabeçalho de pista */
    renderTrackRowContent(row, track, h) {
        // Preserva a alça de redimensionamento se já existir
        const existingHandle = row.querySelector(".track-resize-handle");

        if (track.kind === "ai") {
            const aiName = this.escapeHtml(track.name || "IA — Sugestões");
            if (h >= 40) {
                row.innerHTML = `
                    <div style="display: flex; align-items: center; justify-content: space-between; width: 100%; gap: var(--sp-4);">
                        <span class="track-name-label" style="color: #22c55e; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex: 1; min-width: 0;" title="Clique duplo para renomear: ${aiName}"><i class="fa-solid fa-robot" style="font-size: var(--fs-9);"></i> ${aiName}</span>
                        <div style="display: flex; align-items: center; gap: var(--sp-4); flex-shrink: 0;">
                            <button class="btn-track-visibility btn-track-action" title="Ocultar pista" style="color: var(--text-secondary); font-size: var(--fs-9);"><i class="fa-solid fa-eye"></i></button>
                        </div>
                    </div>
                    <div style="display: flex; justify-content: flex-end; align-items: center; width: 100%; gap: var(--sp-4); margin-top: var(--sp-2);">
                        <button class="btn-track-ai-run" title="✨ Analisar corte atual com a persona selecionada" style="border: 1px solid var(--t-line-strong, rgba(34,197,94,0.35)); background: var(--t-tint-2, rgba(34,197,94,0.08)); color: #22c55e; cursor: pointer; padding: var(--sp-1) var(--sp-6); font-size: var(--fs-9); border-radius: 4px;"><i class="fa-solid fa-wand-magic-sparkles"></i> Analisar</button>
                    </div>
                `;
            } else {
                row.innerHTML = `
                    <div style="display: flex; justify-content: space-between; align-items: center; width: 100%; gap: var(--sp-4);">
                        <span class="track-name-label" style="color: #22c55e; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex: 1; min-width: 0;" title="Clique duplo para renomear: ${aiName}"><i class="fa-solid fa-robot" style="font-size: var(--fs-9);"></i> ${aiName}</span>
                        <div style="display: flex; gap: var(--sp-4); align-items: center; flex-shrink: 0;">
                            <button class="btn-track-visibility btn-track-action" title="Ocultar pista" style="color: var(--text-secondary); font-size: var(--fs-9);"><i class="fa-solid fa-eye"></i></button>
                            <button class="btn-track-ai-run" title="✨ Analisar corte atual com a persona selecionada" style="border: 1px solid var(--t-line-strong, rgba(34,197,94,0.35)); background: var(--t-tint-2, rgba(34,197,94,0.08)); color: #22c55e; cursor: pointer; padding: var(--sp-1) var(--sp-6); font-size: var(--fs-9); border-radius: 4px;"><i class="fa-solid fa-wand-magic-sparkles"></i></button>
                        </div>
                    </div>
                `;
            }
            row.querySelector(".btn-track-visibility").addEventListener("click", () => TIMELINE_STATE.toggleTrackVisibility(track.id));
            row.querySelector(".btn-track-ai-run").addEventListener("click", () => {
                const selector = getActiveElement("select-ai-persona");
                const persona = selector && selector.value !== "none" ? selector.value : "diretora";
                this.runAiTimelineAnalysis(persona);
            });
            this.setupTrackRenameInline(row, track, h);
        } else {
            const isAudio = track.kind === "audio";
            const isText = track.kind === "text";
            const trackVol = track.volume !== undefined ? Number(track.volume) : 1.0;
            const volPct = Math.round(trackVol * 100);

            const muteIcon = track.muted
                ? `<i class="fa-solid fa-volume-xmark" style="color: var(--color-rose);"></i>`
                : `<i class="fa-solid fa-volume-high"></i>`;
            const isLocked = !!track.locked;
            if (row.classList) {
                row.classList.toggle("track-locked", isLocked);
                row.classList.toggle("track-active", TIMELINE_STATE.selectedTrack === track.id);
            }
            const lockShortcut = (typeof KEYMAP_SERVICE !== "undefined" && KEYMAP_SERVICE && typeof KEYMAP_SERVICE.getShortcutDisplay === "function")
                ? KEYMAP_SERVICE.getShortcutDisplay("timeline.toggle_track_lock")
                : "Shift+L";
            const lockTitle = isLocked
                ? `Pista travada com cadeado — clique para destravar (${lockShortcut})`
                : `Travar pista com cadeado (${lockShortcut})`;
            const lockIcon = isLocked
                ? `<i class="fa-solid fa-lock"></i>`
                : `<i class="fa-solid fa-lock-open"></i>`;
            const isSyncLocked = track.syncLocked !== undefined ? !!track.syncLocked : true;
            const syncColor = isSyncLocked ? "var(--accent)" : "var(--text-muted)";
            const syncBtn = `<button class="btn-track-sync-lock btn-track-action" title="${isSyncLocked ? 'Sync Lock ativado: esta pista acompanha operações de Ripple e Inserção' : 'Sync Lock desativado: esta pista permanece fixa no tempo'}" style="color: ${syncColor}; font-size: var(--fs-9);"><i class="fa-solid fa-arrows-left-right-to-line"></i></button>`;
            const lockBtn = `<button class="btn-track-lock btn-track-action ${isLocked ? 'locked' : 'unlocked'}" data-tooltip="${lockTitle}" title="${lockTitle}" style="font-size: var(--fs-9);">${lockIcon}</button>`;

            const visibilityIcon = `<i class="fa-solid fa-eye"></i>`;
            const thumbIcon = track.thumbnailsEnabled
                ? `<i class="fa-solid fa-image" style="color: var(--accent);"></i>`
                : `<i class="fa-regular fa-image" style="color: var(--text-secondary); opacity: 0.5;"></i>`;

            const audioRole = isAudio ? (track.audioRole || track.audio_role || null) : null;
            let kindIcon = "";
            if (isAudio) {
                if (audioRole === "voice") {
                    kindIcon = `<i class="fa-solid fa-microphone" style="font-size: var(--fs-8); color: var(--accent);"></i> `;
                } else if (audioRole === "sfx") {
                    kindIcon = `<i class="fa-solid fa-bolt" style="font-size: var(--fs-8); color: var(--color-violet);"></i> `;
                } else {
                    kindIcon = `<i class="fa-solid fa-music" style="font-size: var(--fs-8); color: var(--color-emerald, #10b981);"></i> `;
                }
            } else if (isText) {
                kindIcon = `<i class="fa-solid fa-font" style="font-size: var(--fs-8); color: #f59e0b;"></i> `;
            }
            const muteBtn = isAudio ? `<button class="btn-track-mute btn-track-action" title="Mutar Trilha (Duplo clique para 100%)" style="color: var(--text-secondary); font-size: var(--fs-10);">${muteIcon}</button>` : "";
            let roleBtn = "";
            if (isAudio) {
                const roleMeta = audioRole === "voice"
                    ? { cls: "role-voice", icon: "fa-microphone", text: "Voz", desc: "Papel da pista: Voz (referência do Auto-Ducking)" }
                    : audioRole === "music"
                        ? { cls: "role-music", icon: "fa-music", text: "Mús", desc: "Papel da pista: Música / Trilha (alvo do Auto-Ducking)" }
                        : audioRole === "sfx"
                            ? { cls: "role-sfx", icon: "fa-bolt", text: "SFX", desc: "Papel da pista: SFX / Efeitos" }
                            : { cls: "role-auto", icon: "fa-microphone-lines", text: "", desc: "Papel da pista: Automático (clique: alternar Voz/Música/SFX · botão direito: escolher)" };
                roleBtn = `<button type="button" class="btn-track-role btn-track-action ${roleMeta.cls}" data-tooltip="${roleMeta.desc}" title="${roleMeta.desc}"><i class="fa-solid ${roleMeta.icon}"></i>${(h >= 40 && roleMeta.text) ? `<span>${roleMeta.text}</span>` : ""}</button>`;
            }
            const volumeSlider = isAudio ? `<input type="range" class="slider-track-volume" min="0" max="1" step="0.01" value="${trackVol}" data-tooltip="Volume: ${volPct}%" title="Volume: ${volPct}%" style="flex: 1; min-width: 30px;">` : "";
            const thumbBtn = (isAudio || isText) ? "" : `<button class="btn-track-thumbnails btn-track-action" title="${track.thumbnailsEnabled ? 'Desativar miniaturas na pista' : 'Ativar miniaturas na pista'}" style="font-size: var(--fs-9);">${thumbIcon}</button>`;

            const escapedTrackName = this.escapeHtml(track.name || "");

            if (h >= 40) {
                row.innerHTML = `
                    <div style="display: flex; align-items: center; justify-content: space-between; width: 100%; gap: var(--sp-4);">
                        <span class="track-name-label" title="Clique duplo para renomear: ${escapedTrackName}" style="cursor: text; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex: 1; min-width: 0;">${kindIcon}${track.id} ${escapedTrackName}</span>
                        <div style="display: flex; align-items: center; gap: var(--sp-4); flex-shrink: 0;">
                            <button class="btn-track-visibility btn-track-action" title="Ocultar pista" style="color: var(--text-secondary); font-size: var(--fs-9);">${visibilityIcon}</button>
                            <button class="btn-track-remove btn-track-action" title="Remover pista (clipes vão para outra pista do mesmo tipo)" style="color: var(--text-muted); font-size: var(--fs-9);"><i class="fa-solid fa-xmark"></i></button>
                        </div>
                    </div>
                    <div style="display: flex; align-items: center; width: 100%; gap: var(--sp-4); margin-top: var(--sp-2);">
                        <div style="display: flex; gap: var(--sp-4); flex-shrink: 0; align-items: center;">
                            ${thumbBtn}
                            ${syncBtn}
                            ${lockBtn}
                            ${muteBtn}
                            ${roleBtn}
                        </div>
                        ${volumeSlider ? `<div class="track-volume-wrapper" title="Volume: ${volPct}% (Duplo clique para 100%)" style="flex: 1; display: flex; align-items: center; min-width: 36px; gap: var(--sp-4); margin-left: var(--sp-2);">${volumeSlider}<span class="track-volume-val" style="font-size: var(--fs-9); font-family: monospace; color: var(--accent); min-width: 26px; text-align: right; flex-shrink: 0; user-select: none;">${volPct}%</span></div>` : ''}
                    </div>
                `;
            } else {
                row.innerHTML = `
                    <div style="display: flex; justify-content: space-between; align-items: center; width: 100%; gap: var(--sp-4);">
                        <span class="track-name-label" title="Clique duplo para renomear: ${escapedTrackName}" style="cursor: text; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex: 1; min-width: 0;">${kindIcon}${track.id} ${escapedTrackName}</span>
                        <div style="display: flex; gap: var(--sp-4); flex-shrink: 0; align-items: center;">
                            ${thumbBtn}
                            <button class="btn-track-visibility btn-track-action" title="Ocultar pista" style="color: var(--text-secondary); font-size: var(--fs-9);">${visibilityIcon}</button>
                            ${syncBtn}
                            ${lockBtn}
                            ${muteBtn}
                            ${roleBtn}
                            <button class="btn-track-remove btn-track-action" title="Remover pista (clipes vão para outra pista do mesmo tipo)" style="color: var(--text-muted); font-size: var(--fs-9);"><i class="fa-solid fa-xmark"></i></button>
                        </div>
                    </div>
                    ${volumeSlider ? `<div class="track-volume-wrapper" title="Volume: ${volPct}% (Duplo clique para 100%)" style="width: 100%; display: flex; align-items: center; gap: var(--sp-4); margin-top: var(--sp-2);">${volumeSlider}<span class="track-volume-val" style="font-size: var(--fs-9); font-family: monospace; color: var(--accent); min-width: 26px; text-align: right; flex-shrink: 0; user-select: none;">${volPct}%</span></div>` : ''}
                `;
            }

            row.querySelector(".btn-track-visibility").addEventListener("click", () => TIMELINE_STATE.toggleTrackVisibility(track.id));
            const btnThumb = row.querySelector(".btn-track-thumbnails");
            if (btnThumb) btnThumb.addEventListener("click", () => TIMELINE_STATE.toggleTrackThumbnails(track.id));
            
            const volumeEl = row.querySelector(".slider-track-volume");
            const volumeWrapper = row.querySelector(".track-volume-wrapper");
            const updateVolumeTooltip = (val) => {
                const pct = Math.round(val * 100);
                const label = `Volume: ${pct}%`;
                if (volumeEl) {
                    volumeEl.setAttribute("data-tooltip", label);
                    volumeEl.title = label;
                }
                if (volumeWrapper) {
                    volumeWrapper.title = `${label} (Duplo clique para 100%)`;
                }
                const valBadge = row.querySelector(".track-volume-val");
                if (valBadge) {
                    valBadge.textContent = `${pct}%`;
                }
                const globalTip = row.ownerDocument.getElementById("global-tooltip");
                if (globalTip && globalTip.classList.contains("visible")) {
                    globalTip.innerHTML = `<div style="font-weight: 400; opacity: 0.95; white-space: pre-line; word-break: break-word;">${label}</div>`;
                }
            };

            const muteEl = row.querySelector(".btn-track-mute");
            if (muteEl) {
                muteEl.addEventListener("click", () => TIMELINE_STATE.toggleTrackMute(track.id));
                muteEl.addEventListener("dblclick", (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (volumeEl) volumeEl.value = 1.0;
                    TIMELINE_STATE.setTrackVolume(track.id, 1.0);
                    updateVolumeTooltip(1.0);
                    const liveTrack = TIMELINE_STATE.getTrack(track.id) || track;
                    if (liveTrack.muted) TIMELINE_STATE.toggleTrackMute(track.id);
                });
            }

            row.querySelector(".btn-track-lock").addEventListener("click", (e) => {
                e.stopPropagation();
                TIMELINE_STATE.selectedTrack = track.id;
                TIMELINE_STATE.toggleTrackLock(track.id);
            });
            const syncEl = row.querySelector(".btn-track-sync-lock");
            if (syncEl) syncEl.addEventListener("click", () => TIMELINE_STATE.toggleTrackSyncLock(track.id));
            row.querySelector(".btn-track-remove").addEventListener("click", async (e) => {
                const btn = e.currentTarget || row.querySelector(".btn-track-remove");
                const liveTrack = TIMELINE_STATE.getTrack(track.id) || track;
                if (liveTrack && liveTrack.locked) {
                    if (typeof window !== "undefined" && typeof window.showToast === "function") {
                        window.showToast("Destrave o cadeado da pista antes de removê-la.", "warning", btn);
                    }
                    return;
                }
                const confirmed = await (window.showConfirmPopover || showConfirmPopover)({
                    targetEl: btn,
                    title: `Remover a pista "${track.id} ${track.name}"?`,
                    message: "Os clipes dela serão movidos para outra pista do mesmo tipo.",
                    confirmText: "Remover Pista",
                    cancelText: "Cancelar",
                    danger: true
                });
                if (confirmed) {
                    if (!TIMELINE_STATE.removeTrack(track.id)) {
                        if (typeof window !== "undefined" && typeof window.showToast === "function") {
                            window.showToast("Não é possível remover: é necessário ao menos uma pista destravada do mesmo tipo.", "warning", btn);
                        } else {
                            window.showToast("Não é possível remover: a timeline precisa de ao menos uma pista de vídeo.", "warning", btn);
                        }
                    }
                }
            });
            
            if (volumeEl) {
                volumeEl.addEventListener("input", (e) => {
                    const val = parseFloat(e.target.value);
                    TIMELINE_STATE.setTrackVolume(track.id, val);
                    updateVolumeTooltip(val);
                });
                volumeEl.addEventListener("dblclick", (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    volumeEl.value = 1.0;
                    TIMELINE_STATE.setTrackVolume(track.id, 1.0);
                    updateVolumeTooltip(1.0);
                    if (track.muted) TIMELINE_STATE.toggleTrackMute(track.id);
                });
            }
            
            const roleEl = row.querySelector(".btn-track-role");
            if (roleEl) {
                roleEl.addEventListener("click", (e) => {
                    e.stopPropagation();
                    const next = TIMELINE_STATE.cycleTrackAudioRole(track.id);
                    if (next !== false && typeof window !== "undefined" && typeof window.showToast === "function") {
                        const nomePapel = next === "voice"
                            ? "Voz (referência do Auto-Ducking)"
                            : next === "music"
                                ? "Música / Trilha"
                                : next === "sfx"
                                    ? "SFX / Efeitos"
                                    : "Automático";
                        window.showToast(`Pista ${track.id}: ${nomePapel}`, "info");
                    }
                    if (typeof window !== "undefined" && window.timelineInteraction?.refreshClipInspector) {
                        window.timelineInteraction.refreshClipInspector();
                    }
                });
                roleEl.addEventListener("contextmenu", (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    this.showAudioTrackRoleMenu(e.clientX, e.clientY, track, roleEl.ownerDocument || document);
                });
            }
            row.oncontextmenu = isAudio ? (e) => {
                if (e.target && (e.target.tagName === "INPUT" || e.target.isContentEditable)) return;
                e.preventDefault();
                e.stopPropagation();
                this.showAudioTrackRoleMenu(e.clientX, e.clientY, track, row.ownerDocument || document);
            } : null;

            this.setupTrackRenameInline(row, track, h);
        }

        // Restaura a alça de redimensionamento caso tenha sido recriada
        if (existingHandle && !row.querySelector(".track-resize-handle")) {
            row.appendChild(existingHandle);
        }
    }

    /** Menu de contexto compacto no cabeçalho da pista de áudio para escolher papel (Voz / Música / SFX / Automático). */
    showAudioTrackRoleMenu(clientX, clientY, track, doc = document) {
        const old = doc.getElementById("custom-track-role-menu");
        if (old) old.remove();

        const win = doc.defaultView || window;
        const menu = doc.createElement("div");
        menu.id = "custom-track-role-menu";
        menu.className = "custom-context-menu";
        menu.style.cssText = `position:fixed; left:${clientX}px; top:${clientY}px; width:235px; z-index:100000; padding:6px 0;`;

        const title = doc.createElement("div");
        title.style.cssText = "padding:6px 12px; font-size:var(--fs-10); font-weight:bold; color:var(--accent); border-bottom:1px solid var(--border-glass); margin-bottom:4px; display:flex; align-items:center; gap:6px;";
        title.innerHTML = `<i class="fa-solid fa-sliders"></i> PAPEL DA PISTA [${this.escapeHtml(track.id)}]`;
        menu.appendChild(title);

        const curRole = track.audioRole || track.audio_role || null;
        const opcoes = [
            { role: "voice", icon: "fa-microphone", color: "var(--accent)", label: "Voz (referência do Auto-Ducking)" },
            { role: "music", icon: "fa-music", color: "var(--color-emerald, #10b981)", label: "Música / Trilha (alvo Ducking)" },
            { role: "sfx", icon: "fa-bolt", color: "var(--color-violet)", label: "SFX / Efeitos" },
            { role: null, icon: "fa-circle-dot", color: "var(--text-muted)", label: "Automático (padrão)" },
        ];

        for (const op of opcoes) {
            const item = doc.createElement("div");
            item.className = "menu-item";
            item.style.cssText = "display:flex; align-items:center; justify-content:space-between; padding:7px 12px; cursor:pointer; font-size:var(--fs-11);";
            const ativo = curRole === op.role;
            item.innerHTML = `
                <span style="display:flex; align-items:center; gap:var(--sp-8);">
                    <i class="fa-solid ${op.icon}" style="color:${op.color}; width:14px; text-align:center;"></i>
                    <span>${op.label}</span>
                </span>
                ${ativo ? `<i class="fa-solid fa-check" style="color:var(--accent); font-size:var(--fs-10);"></i>` : ""}
            `;
            item.onclick = () => {
                TIMELINE_STATE.setTrackAudioRole(track.id, op.role);
                if (typeof win.timelineInteraction?.refreshClipInspector === "function") {
                    win.timelineInteraction.refreshClipInspector();
                }
                menu.remove();
            };
            menu.appendChild(item);
        }

        doc.body.appendChild(menu);
        const rect = menu.getBoundingClientRect();
        if (rect.right > win.innerWidth) menu.style.left = `${win.innerWidth - rect.width - 10}px`;
        if (rect.bottom > win.innerHeight) menu.style.top = `${win.innerHeight - rect.height - 10}px`;

        const closeHandler = (evt) => {
            if (!menu.contains(evt.target)) {
                menu.remove();
                doc.removeEventListener("mousedown", closeHandler);
            }
        };
        setTimeout(() => doc.addEventListener("mousedown", closeHandler), 10);
    }

    /**
     * Configura a renomeação inline de pista ao dar duplo clique no nome da pista.
     * Abre uma caixinha de texto sutil diretamente no lugar do nome, sem popups do navegador,
     * com a barra de digitação piscando e confirmação via Enter ou clique fora (blur).
     */
    setupTrackRenameInline(row, track, h) {
        const nameLabel = row.querySelector(".track-name-label");
        if (!nameLabel) return;

        nameLabel.addEventListener("dblclick", (e) => {
            e.preventDefault();
            e.stopPropagation();

            const liveTrack = (typeof TIMELINE_STATE !== "undefined" && TIMELINE_STATE.getTrack)
                ? (TIMELINE_STATE.getTrack(track.id) || track)
                : track;
            if (liveTrack && liveTrack.kind !== "ai" && liveTrack.locked) {
                if (typeof window !== "undefined" && typeof window.showToast === "function") {
                    window.showToast("A pista está travada com cadeado", "warning");
                }
                return;
            }

            // Limpa seleções residuais de texto no navegador
            const sel = window.getSelection();
            if (sel && sel.rangeCount > 0) sel.removeAllRanges();

            // Evita abrir múltiplos campos no mesmo label
            if (nameLabel.querySelector(".track-name-input")) return;

            // Oculta e limpa tooltips globais abertos sobre o elemento
            const globalTip = row.ownerDocument?.getElementById("global-tooltip");
            if (globalTip) globalTip.classList.remove("visible");

            nameLabel.removeAttribute("data-tooltip");
            nameLabel.removeAttribute("title");

            let kindIcon = "";
            if (track.kind === "audio") {
                kindIcon = `<i class="fa-solid fa-music" style="font-size: var(--fs-8); color: var(--color-emerald, #10b981);"></i> `;
            } else if (track.kind === "text") {
                kindIcon = `<i class="fa-solid fa-font" style="font-size: var(--fs-8); color: #f59e0b;"></i> `;
            } else if (track.kind === "ai") {
                kindIcon = `<i class="fa-solid fa-robot" style="font-size: var(--fs-9); color: #22c55e;"></i> `;
            }

            const currentName = track.name || "";
            this.editingTrackId = track.id;

            nameLabel.style.display = "inline-flex";
            nameLabel.style.alignItems = "center";
            nameLabel.style.gap = "4px";
            nameLabel.style.overflow = "visible";

            nameLabel.innerHTML = `
                <span class="track-id-prefix" style="user-select: none; flex-shrink: 0; opacity: 0.85; font-size: var(--fs-10); font-weight: 700; pointer-events: none;">${kindIcon}${track.id}</span>
                <input type="text" class="track-name-input" value="${this.escapeHtml(currentName)}" spellcheck="false" autocomplete="off" />
            `;

            const input = nameLabel.querySelector(".track-name-input");
            if (!input) return;

            let isFinalized = false;

            const finishRename = (shouldSave) => {
                if (isFinalized) return;
                isFinalized = true;
                this.editingTrackId = null;

                const trimmed = input.value.trim();
                if (shouldSave && trimmed && trimmed !== currentName) {
                    TIMELINE_STATE.renameTrack(track.id, trimmed);
                } else {
                    this.renderTrackRowContent(row, track, h);
                }
            };

            input.addEventListener("keydown", (ev) => {
                ev.stopPropagation();
                if (ev.key === "Enter") {
                    ev.preventDefault();
                    finishRename(true);
                } else if (ev.key === "Escape") {
                    ev.preventDefault();
                    finishRename(false);
                }
            });

            input.addEventListener("keyup", (ev) => ev.stopPropagation());
            input.addEventListener("keypress", (ev) => ev.stopPropagation());
            input.addEventListener("mousedown", (ev) => ev.stopPropagation());
            input.addEventListener("mouseup", (ev) => ev.stopPropagation());
            input.addEventListener("click", (ev) => ev.stopPropagation());
            input.addEventListener("dblclick", (ev) => ev.stopPropagation());
            input.addEventListener("contextmenu", (ev) => ev.stopPropagation());

            input.addEventListener("blur", () => {
                finishRename(true);
            });

            requestAnimationFrame(() => {
                input.focus();
                input.select();
            });
        });
    }

    /** Sincroniza o scroll vertical dos cabeçalhos com o canvas. */
    syncTrackHeadersScroll() {
        const container = getActiveElement("timeline-track-headers");
        if (!container) return;
        const inner = container.querySelector("#timeline-track-headers-inner");
        if (inner) {
            inner.style.transform = `translateY(${-TIMELINE_STATE.scrollTop}px)`;
        }
    }

    // ── SISTEMA DE KEYMAP & PERFIS NLE ────────────────────────────────────
    initKeymapManager() {
        const btnHelp = document.getElementById("btn-timeline-help");
        const btnMaximize = document.getElementById("btn-maximize-help");
        const modalHelpCard = document.getElementById("modal-timeline-help-card");
        const btnCloseHelp = document.getElementById("btn-close-help");
        const modalHelp = document.getElementById("modal-timeline-help");
        const selectPreset = document.getElementById("select-keymap-preset");
        const tabBtnVirtual = document.getElementById("tab-btn-keymap-virtual");
        const tabBtnCheatsheet = document.getElementById("tab-btn-keymap-cheatsheet");
        const tabBtnEditor = document.getElementById("tab-btn-keymap-editor");
        const containerVirtual = document.getElementById("container-keymap-virtual");
        const containerCheatsheet = document.getElementById("container-keymap-cheatsheet");
        const containerEditor = document.getElementById("container-keymap-editor");
        const inputSearch = document.getElementById("input-search-keymap");
        const categoryPills = document.getElementById("keymap-category-pills");
        const btnExport = document.getElementById("btn-export-keymap");
        const btnImport = document.getElementById("btn-import-keymap");
        const fileImport = document.getElementById("file-import-keymap");
        const btnReset = document.getElementById("btn-reset-keymap");

        this._activeEditorCategory = "all";
        this._keymapSearchQuery = "";
        this._vkActiveLayer = "none";
        this._vkManualLayer = "none";

        const refreshAll = () => {
            if (selectPreset) selectPreset.value = KEYMAP_SERVICE.getActivePreset();
            const lblPreset = document.getElementById("lbl-active-preset-name");
            if (lblPreset) {
                lblPreset.textContent = PRESET_NAMES[KEYMAP_SERVICE.getActivePreset()] || "Personalizado";
            }
            this.renderVirtualKeyboardUI();
            this.renderKeymapCheatsheet();
            this.renderKeymapEditor(this._activeEditorCategory, this._keymapSearchQuery);
        };

        if (btnMaximize && modalHelpCard) {
            btnMaximize.addEventListener("click", () => {
                modalHelpCard.classList.toggle("is-maximized");
                const isMax = modalHelpCard.classList.contains("is-maximized");
                btnMaximize.innerHTML = isMax ? `<i class="fa-solid fa-compress"></i>` : `<i class="fa-solid fa-expand"></i>`;
                btnMaximize.title = isMax ? "Restaurar Janela" : "Alternar Tela Cheia";
            });
        }

        if (btnHelp && modalHelp) {
            btnHelp.addEventListener("click", () => {
                modalHelp.style.display = "flex";
                refreshAll();
            });
            if (btnCloseHelp) {
                btnCloseHelp.addEventListener("click", () => {
                    modalHelp.style.display = "none";
                });
            }
            modalHelp.addEventListener("click", (e) => {
                if (e.target === modalHelp) {
                    modalHelp.style.display = "none";
                }
            });
            window.addEventListener("keydown", (e) => {
                const recorderModal = document.getElementById("modal-key-recorder");
                if (recorderModal && recorderModal.style.display !== "none") return;
                if (e.key === "Escape" && modalHelp.style.display !== "none") {
                    modalHelp.style.display = "none";
                }
            });
        }

        if (selectPreset) {
            selectPreset.addEventListener("change", (e) => {
                KEYMAP_SERVICE.setPreset(e.target.value);
                refreshAll();
                if (typeof window.showToast === "function") {
                    window.showToast(`Perfil alterado para: ${PRESET_NAMES[e.target.value] || e.target.value}`, "info");
                }
            });
        }

        const switchTab = (activeTab) => {
            [tabBtnVirtual, tabBtnCheatsheet, tabBtnEditor].forEach(btn => {
                if (btn) btn.classList.remove("active");
            });
            if (containerVirtual) containerVirtual.style.display = "none";
            if (containerCheatsheet) containerCheatsheet.style.display = "none";
            if (containerEditor) containerEditor.style.display = "none";

            if (activeTab === "virtual") {
                if (tabBtnVirtual) tabBtnVirtual.classList.add("active");
                if (containerVirtual) containerVirtual.style.display = "flex";
                this.renderVirtualKeyboardUI();
            } else if (activeTab === "cheatsheet") {
                if (tabBtnCheatsheet) tabBtnCheatsheet.classList.add("active");
                if (containerCheatsheet) containerCheatsheet.style.display = "flex";
                this.renderKeymapCheatsheet();
            } else if (activeTab === "editor") {
                if (tabBtnEditor) tabBtnEditor.classList.add("active");
                if (containerEditor) containerEditor.style.display = "flex";
                this.renderKeymapEditor(this._activeEditorCategory, this._keymapSearchQuery);
            }
        };

        if (tabBtnVirtual) tabBtnVirtual.addEventListener("click", () => switchTab("virtual"));
        if (tabBtnCheatsheet) tabBtnCheatsheet.addEventListener("click", () => switchTab("cheatsheet"));
        if (tabBtnEditor) tabBtnEditor.addEventListener("click", () => switchTab("editor"));

        if (inputSearch) {
            inputSearch.addEventListener("input", (e) => {
                this._keymapSearchQuery = e.target.value.toLowerCase().trim();
                this.renderKeymapEditor(this._activeEditorCategory, this._keymapSearchQuery);
            });
        }

        if (categoryPills) {
            categoryPills.querySelectorAll(".keymap-pill-filter").forEach(pill => {
                pill.addEventListener("click", () => {
                    categoryPills.querySelectorAll(".keymap-pill-filter").forEach(p => p.classList.remove("active"));
                    pill.classList.add("active");
                    this._activeEditorCategory = pill.dataset.category || "all";
                    this.renderKeymapEditor(this._activeEditorCategory, this._keymapSearchQuery);
                });
            });
        }

        if (btnExport) {
            btnExport.addEventListener("click", () => {
                KEYMAP_SERVICE.exportJSON();
                if (typeof window.showToast === "function") {
                    window.showToast("Atalhos exportados em arquivo JSON", "success");
                }
            });
        }

        if (btnImport && fileImport) {
            btnImport.addEventListener("click", () => {
                fileImport.click();
            });
            fileImport.addEventListener("change", (e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                const reader = new FileReader();
                reader.onload = (ev) => {
                    const result = KEYMAP_SERVICE.importJSON(ev.target.result);
                    if (result.success) {
                        if (typeof window.showToast === "function") {
                            window.showToast("Atalhos customizados importados com sucesso!", "success");
                        }
                        refreshAll();
                    } else {
                        if (typeof window.showToast === "function") {
                            window.showToast(`Erro na importação: ${result.error}`, "error");
                        }
                    }
                    fileImport.value = "";
                };
                reader.readAsText(file);
            });
        }

        if (btnReset) {
            btnReset.addEventListener("click", async (e) => {
                const btn = e.currentTarget || btnReset;
                const ok = await (window.showConfirmPopover || showConfirmPopover)({
                    targetEl: btn,
                    title: "Restaurar Atalhos de Fábrica?",
                    message: "Deseja restaurar todos os atalhos para os valores de fábrica do CapIAu?",
                    confirmText: "Restaurar Padrão",
                    cancelText: "Cancelar",
                    danger: true
                });
                if (ok) {
                    KEYMAP_SERVICE.resetAllToDefault();
                    refreshAll();
                    if (typeof window.showToast === "function") {
                        window.showToast("Atalhos restaurados para o padrão de fábrica", "info", btn);
                    }
                }
            });
        }

        STATE.on("keymapChanged", () => {
            refreshAll();
        });

        this.initVirtualKeyboardEvents();
        this.initKeyRecorderModal();
        refreshAll();
    }

    renderVirtualKeyboardUI() {
        const reverseMap = KEYMAP_SERVICE.getReverseBindingMap();
        const keycaps = document.querySelectorAll(".vk-keycap");
        const activeLayer = this._vkActiveLayer || "none";

        keycaps.forEach(keyEl => {
            const code = keyEl.dataset.code;
            if (!code) return;

            // Limpa classes anteriores de categorias
            keyEl.classList.remove(
                "vk-cat-playback", "vk-cat-tools", "vk-cat-edit", 
                "vk-cat-markers", "vk-cat-ai", "vk-cat-canvas_history", "vk-cat-workspace_numpad"
            );

            // Remove ponto indicador antigo se existir
            const oldDot = keyEl.querySelector(".vk-key-dot");
            if (oldDot) oldDot.remove();

            let combo = code;
            if (activeLayer === "shift") combo = "Shift+" + code;
            else if (activeLayer === "ctrl") combo = "Ctrl+" + code;
            else if (activeLayer === "alt") combo = "Alt+" + code;
            else if (activeLayer === "ctrl-alt") combo = "Ctrl+Alt+" + code;

            const cmd = reverseMap[combo] || (activeLayer === "none" ? reverseMap[code] : null);

            if (cmd) {
                keyEl.classList.add(`vk-cat-${cmd.category}`);
                const dot = document.createElement("span");
                dot.className = "vk-key-dot";
                if (cmd.category === "playback") dot.style.backgroundColor = "var(--accent)";
                else if (cmd.category === "tools") dot.style.backgroundColor = "var(--color-amber)";
                else if (cmd.category === "edit") dot.style.backgroundColor = "var(--color-violet)";
                else if (cmd.category === "markers") dot.style.backgroundColor = "var(--color-sky)";
                else if (cmd.category === "ai") dot.style.backgroundColor = "#ec4899";
                else if (cmd.category === "workspace_numpad") dot.style.backgroundColor = "#10b981";
                else dot.style.backgroundColor = "#94a3b8";
                keyEl.appendChild(dot);
                const cmdName = cmd.label || cmd.name || cmd.id;
                keyEl.title = `${cmdName} [${KEYMAP_SERVICE.formatCombo(combo)}]`;
            } else {
                keyEl.title = `Tecla [${KEYMAP_SERVICE.formatCombo(combo)}] (sem comando nesta camada)`;
            }
        });

        this.renderSchematicIndex(reverseMap);
    }

    renderSchematicIndex(reverseMap) {
        const listPlayback = document.getElementById("vk-schematic-list-playback");
        const listEdit = document.getElementById("vk-schematic-list-edit");
        const listTools = document.getElementById("vk-schematic-list-tools");
        const listWorkspace = document.getElementById("vk-schematic-list-workspace");

        if (!listPlayback || !listEdit || !listTools) return;

        listPlayback.innerHTML = "";
        listEdit.innerHTML = "";
        listTools.innerHTML = "";
        if (listWorkspace) listWorkspace.innerHTML = "";

        if (!reverseMap) {
            reverseMap = KEYMAP_SERVICE.getReverseBindingMap();
        }

        // Agrupa por categoria para renderização esquemática
        Object.entries(reverseMap).forEach(([combo, cmd]) => {
            const item = document.createElement("div");
            item.className = "vk-schematic-item";
            item.dataset.code = combo.split("+").pop();
            item.dataset.combo = combo;

            const cleanKey = KEYMAP_SERVICE.formatCombo(combo);
            const cmdName = cmd.label || cmd.name || cmd.id;

            let badgeColor = "var(--accent)";
            if (cmd.category === "edit") badgeColor = "var(--color-violet)";
            else if (cmd.category === "tools") badgeColor = "var(--color-amber)";
            else if (cmd.category === "workspace_numpad") badgeColor = "#34d399";
            else if (cmd.category === "markers") badgeColor = "var(--color-sky)";
            else if (cmd.category === "ai") badgeColor = "#ec4899";
            else if (cmd.category === "canvas_history") badgeColor = "#06b6d4";

            item.innerHTML = `
                <div style="display: flex; align-items: center; gap: var(--sp-6); min-width: 0;">
                    <kbd style="padding: var(--sp-1) var(--sp-4); border-radius: 3px; background: rgba(0,0,0,0.5); border: 1px solid var(--t-line-strong, rgba(255,255,255,0.12)); font-family: monospace; font-weight: 700; font-size: var(--fs-10); color: ${badgeColor}; white-space: nowrap;">${cleanKey}</kbd>
                    <span style="font-weight: 600; color: rgba(255,255,255,0.9); font-size: var(--fs-11); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${cmdName}</span>
                </div>
                <span style="font-size: var(--fs-9); color: var(--text-muted); font-family: monospace; margin-left: var(--sp-4);">→</span>
            `;

            // Hover bidirecional: passa no índice -> ilumina a tecla
            item.addEventListener("mouseenter", () => {
                this.highlightKeycap(item.dataset.code);
            });
            item.addEventListener("mouseleave", () => {
                this.clearKeymapHighlight();
            });
            item.addEventListener("click", () => {
                this.triggerKeymapFeedback(item.dataset.code, combo, cmd);
            });

            if (cmd.category === "playback") {
                listPlayback.appendChild(item);
            } else if (cmd.category === "edit") {
                listEdit.appendChild(item);
            } else if (cmd.category === "workspace_numpad") {
                if (listWorkspace) listWorkspace.appendChild(item);
            } else {
                listTools.appendChild(item);
            }
        });
    }

    highlightKeycap(code) {
        const keyEl = document.querySelector(`.vk-keycap[data-code="${code}"]`);
        if (keyEl) keyEl.classList.add("highlight-hover");
    }

    highlightSchematicItem(code, combo) {
        let exactMatchFound = false;

        // 1. Prioridade absoluta: correspondência exata pelo combo ativo (ex: "Alt+KeyF", "Shift+KeyF" ou "KeyF")
        if (combo) {
            document.querySelectorAll(".vk-schematic-item").forEach(item => {
                if (item.dataset.combo === combo) {
                    item.classList.add("active");
                    item.scrollIntoView({ behavior: "smooth", block: "nearest" });
                    exactMatchFound = true;
                } else {
                    item.classList.remove("active");
                }
            });
        }

        // 2. Se nenhuma combinação exata foi encontrada e a camada for a padrão (sem modificador no combo)
        if (!exactMatchFound && code && combo && !combo.includes("+")) {
            let firstScrolled = false;
            document.querySelectorAll(".vk-schematic-item").forEach(item => {
                if (item.dataset.combo === code) {
                    item.classList.add("active");
                    if (!firstScrolled) {
                        item.scrollIntoView({ behavior: "smooth", block: "nearest" });
                        firstScrolled = true;
                    }
                    exactMatchFound = true;
                }
            });
        }

        // 3. Se não houver nada mapeado para esta combinação específica, desmarca os itens esquemáticos
        if (!exactMatchFound) {
            document.querySelectorAll(".vk-schematic-item").forEach(item => {
                item.classList.remove("active");
            });
        }
    }

    clearKeymapHighlight() {
        document.querySelectorAll(".vk-keycap").forEach(k => k.classList.remove("highlight-hover"));
        document.querySelectorAll(".vk-schematic-item").forEach(item => item.classList.remove("active"));
    }

    triggerKeymapFeedback(code, comboDisplay, cmd) {
        document.querySelectorAll(".vk-keycap").forEach(k => k.classList.remove("is-pressed"));
        const keyEl = document.querySelector(`.vk-keycap[data-code="${code}"]`);
        if (keyEl) {
            keyEl.classList.add("is-pressed");
            setTimeout(() => keyEl.classList.remove("is-pressed"), 250);
        }

        this.highlightSchematicItem(code, comboDisplay);

        const badge = document.getElementById("vk-live-combo-badge");
        const title = document.getElementById("vk-live-action-title");
        const desc = document.getElementById("vk-live-action-desc");

        const cleanCombo = KEYMAP_SERVICE.formatCombo(comboDisplay);
        if (badge) badge.textContent = cleanCombo;

        if (cmd) {
            const cmdName = cmd.label || cmd.name || cmd.id;
            if (title) title.innerHTML = `<i class="fa-solid fa-circle-check" style="color: var(--accent);"></i> <span>${cmdName}</span>`;
            if (desc) desc.textContent = cmd.description || "Comando atribuído.";
        } else {
            if (title) title.innerHTML = `<i class="fa-solid fa-circle-xmark" style="color: var(--text-muted);"></i> <span style="color: var(--text-muted);">Nenhuma ação mapeada</span>`;
            if (desc) desc.textContent = `Nenhum comando atribuído à combinação [${cleanCombo}] no perfil ativo.`;
        }
    }

    initVirtualKeyboardEvents() {
        const modal = document.getElementById("modal-timeline-help");

        // Botões de camada de modificadores
        document.querySelectorAll(".vk-mod-btn").forEach(btn => {
            btn.addEventListener("click", () => {
                const layer = btn.dataset.layer || "none";
                this._vkManualLayer = layer;
                this.setVirtualKeyboardLayer(layer);
            });
        });

        // Hover bidirecional e clique nas teclas do teclado virtual
        document.querySelectorAll(".vk-keycap").forEach(keyEl => {
            keyEl.addEventListener("mouseenter", () => {
                const code = keyEl.dataset.code;
                let combo = code;
                const activeLayer = this._vkActiveLayer || "none";
                if (activeLayer === "shift") combo = "Shift+" + code;
                else if (activeLayer === "ctrl") combo = "Ctrl+" + code;
                else if (activeLayer === "alt") combo = "Alt+" + code;
                else if (activeLayer === "ctrl-alt") combo = "Ctrl+Alt+" + code;

                const reverseMap = KEYMAP_SERVICE.getReverseBindingMap();
                const cmd = reverseMap[combo] || (activeLayer === "none" ? reverseMap[code] : null);

                this.highlightSchematicItem(code, combo);

                // Prévia ao vivo no rodapé
                const badge = document.getElementById("vk-live-combo-badge");
                const title = document.getElementById("vk-live-action-title");
                const desc = document.getElementById("vk-live-action-desc");
                const cleanCombo = KEYMAP_SERVICE.formatCombo(combo);

                if (badge) badge.textContent = cleanCombo;
                if (cmd) {
                    const cmdName = cmd.label || cmd.name || cmd.id;
                    if (title) title.innerHTML = `<i class="fa-solid fa-circle-info" style="color: var(--accent);"></i> <span>${cmdName}</span>`;
                    if (desc) desc.textContent = cmd.description || "";
                } else {
                    if (title) title.innerHTML = `<span style="color: var(--text-muted);">Tecla [${cleanCombo}]</span>`;
                    if (desc) desc.textContent = "Nenhum comando mapeado nesta tecla para a camada atual.";
                }
            });

            keyEl.addEventListener("mouseleave", () => {
                this.clearKeymapHighlight();
            });

            keyEl.addEventListener("click", () => {
                const code = keyEl.dataset.code;
                let combo = code;
                const activeLayer = this._vkActiveLayer || "none";
                if (activeLayer === "shift") combo = "Shift+" + code;
                else if (activeLayer === "ctrl") combo = "Ctrl+" + code;
                else if (activeLayer === "alt") combo = "Alt+" + code;
                else if (activeLayer === "ctrl-alt") combo = "Ctrl+Alt+" + code;

                const reverseMap = KEYMAP_SERVICE.getReverseBindingMap();
                const cmd = reverseMap[combo] || (activeLayer === "none" ? reverseMap[code] : null);

                this.triggerKeymapFeedback(code, combo, cmd);
            });
        });

        // Escuta digitação física de teclas reais dentro do modal
        window.addEventListener("keydown", (e) => {
            if (!modal || modal.style.display === "none") return;
            const recorderModal = document.getElementById("modal-key-recorder");
            if (recorderModal && recorderModal.style.display !== "none") return;

            // Ignora se estiver digitando no campo de busca do editor
            if (e.target && e.target.tagName === "INPUT") return;

            // Evita que o Alt acione atalhos de janela/menus nativos do navegador no Windows
            if (e.key === "Alt" || e.altKey) {
                e.preventDefault();
            }

            // Atualiza camada de modificadores
            if (e.ctrlKey && e.altKey) {
                if (this._vkActiveLayer !== "ctrl-alt") this.setVirtualKeyboardLayer("ctrl-alt");
            } else if (e.shiftKey && this._vkActiveLayer !== "shift") {
                this.setVirtualKeyboardLayer("shift");
            } else if ((e.ctrlKey || e.metaKey) && this._vkActiveLayer !== "ctrl") {
                this.setVirtualKeyboardLayer("ctrl");
            } else if (e.altKey && this._vkActiveLayer !== "alt") {
                this.setVirtualKeyboardLayer("alt");
            }

            // Se pressionou apenas uma tecla modificadora isolada (ex: Shift, Ctrl, Alt)
            const isModifierOnly = ["Alt", "Control", "Shift", "Meta"].includes(e.key) ||
                ["AltLeft", "AltRight", "ControlLeft", "ControlRight", "ShiftLeft", "ShiftRight", "MetaLeft", "MetaRight"].includes(e.code);

            if (isModifierOnly) {
                const modKeyEl = document.querySelector(`.vk-keycap[data-code="${e.code}"]`);
                if (modKeyEl) {
                    modKeyEl.classList.add("is-pressed");
                    setTimeout(() => modKeyEl.classList.remove("is-pressed"), 200);
                }
                return;
            }

            const parts = [];
            if (e.ctrlKey || e.metaKey) parts.push("Ctrl");
            if (e.altKey) parts.push("Alt");
            if (e.shiftKey) parts.push("Shift");

            let code = e.code;
            if (!code || code === "Unidentified") {
                code = e.key.length === 1 ? `Key${e.key.toUpperCase()}` : e.key;
            }
            parts.push(code);

            const fullCombo = parts.join("+");
            const reverseMap = KEYMAP_SERVICE.getReverseBindingMap();
            const cmd = reverseMap[fullCombo] || reverseMap[code];

            this.triggerKeymapFeedback(code, fullCombo, cmd);
        });

        window.addEventListener("keyup", (e) => {
            if (!modal || modal.style.display === "none") return;
            if (!e.shiftKey && !e.ctrlKey && !e.altKey) {
                // Quando todas as teclas modificadoras físicas são soltas, restaura a camada manual ativa
                const targetLayer = this._vkManualLayer || "none";
                if (this._vkActiveLayer !== targetLayer) {
                    this.setVirtualKeyboardLayer(targetLayer);
                }
            }
        });
    }

    setVirtualKeyboardLayer(layer) {
        this._vkActiveLayer = layer;
        document.querySelectorAll(".vk-mod-btn").forEach(btn => {
            if (btn.dataset.layer === layer) {
                btn.classList.add("active");
                btn.style.background = "rgba(6,182,212,0.2)";
                btn.style.borderColor = "var(--accent)";
                btn.style.color = "var(--accent)";
            } else {
                btn.classList.remove("active");
                btn.style.background = "rgba(255,255,255,0.04)";
                btn.style.borderColor = "var(--t-line-weak, rgba(255,255,255,0.08))";
                btn.style.color = "var(--text-secondary)";
            }
        });
        this.renderVirtualKeyboardUI();
    }

    renderKeymapCheatsheet() {
        const container = document.getElementById("keymap-cheatsheet-content");
        if (!container) return;

        const categoryIcons = {
            playback: "fa-play",
            tools: "fa-toolbox",
            edit: "fa-scissors",
            markers: "fa-bookmark",
            ai: "fa-wand-magic-sparkles",
            canvas_history: "fa-sliders",
            workspace_numpad: "fa-table-columns"
        };

        const activePreset = KEYMAP_SERVICE.getActivePreset();
        let html = "";

        // Renderiza cada categoria
        Object.entries(COMMAND_CATEGORIES).forEach(([catId, catMeta], index) => {
            const cmds = Object.values(COMMANDS_CATALOG).filter(c => c.category === catId);
            if (cmds.length === 0) return;

            const icon = categoryIcons[catId] || "fa-keyboard";
            const catTitle = catMeta.label || catMeta.name || catId;

            html += `
            <div style="background: rgba(255,255,255,0.02); border: 1px solid var(--t-line-weak, rgba(255,255,255,0.05)); border-radius: 8px; padding: var(--sp-10) var(--sp-12);">
                <h4 style="color: #fff; margin: 0 0 var(--sp-8) 0; font-size: var(--fs-12); font-weight: 700; display: flex; align-items: center; gap: var(--sp-6);">
                    <i class="fa-solid ${icon}" style="color: var(--accent); font-size: var(--fs-10);"></i> ${catTitle}
                </h4>
                <div style="display: grid; grid-template-columns: minmax(190px, 240px) 1fr; gap: var(--sp-8) var(--sp-12); font-size: var(--fs-12); align-items: start;">
            `;

            cmds.forEach(cmd => {
                const badgesHtml = KEYMAP_SERVICE.getShortcutBadgesHTML(cmd.id);
                const cmdName = cmd.label || cmd.name || cmd.id;
                html += `
                    <div>${badgesHtml}</div>
                    <div>
                        <strong style="color: #fff; display: block; font-size: var(--fs-12); margin-bottom: var(--sp-2);">${cmdName}</strong>
                        <span style="color: rgba(255,255,255,0.7); font-size: var(--fs-11); line-height: 1.4; display: block;">${cmd.description}</span>
                    </div>
                `;
            });

            html += `
                </div>
            </div>
            `;
        });

        // 8. Pistas Dinâmicas (Multipista)
        html += `
        <div style="background: rgba(255,255,255,0.02); border: 1px solid var(--t-line-weak, rgba(255,255,255,0.05)); border-radius: 8px; padding: var(--sp-10) var(--sp-12);">
            <h4 style="color: #fff; margin: 0 0 var(--sp-6) 0; font-size: var(--fs-12); font-weight: 700; display: flex; align-items: center; gap: var(--sp-6);">
                <i class="fa-solid fa-layer-group" style="color: var(--accent); font-size: var(--fs-10);"></i> 8. Pistas Dinâmicas (Multipista)
            </h4>
            <p style="margin: 0; font-size: var(--fs-12); color: rgba(255,255,255,0.85); line-height: 1.5;">
                Crie quantas pistas precisar pelo botão <strong>+</strong> no topo da sidebar de trilhas. Cada faixa possui <strong>volume, mute, trava (cadeado)</strong> e o modo <strong>ímã <i class="fa-solid fa-magnet" style="font-size: var(--fs-9);"></i></strong>: faixas magnéticas mantêm clipes grudados em sequência contínua; faixas livres permitem posicionamento em qualquer ponto no tempo.
            </p>
        </div>
        `;

        container.innerHTML = html;
    }

    renderKeymapEditor(activeCategory = "all", searchQuery = "") {
        const tbody = document.getElementById("keymap-editor-table-body");
        if (!tbody) return;

        let cmds = Object.values(COMMANDS_CATALOG);

        if (activeCategory !== "all") {
            cmds = cmds.filter(c => c.category === activeCategory);
        }

        if (searchQuery) {
            cmds = cmds.filter(c => 
                (c.label || c.name || c.id).toLowerCase().includes(searchQuery) ||
                (c.description || "").toLowerCase().includes(searchQuery) ||
                (c.id || "").toLowerCase().includes(searchQuery)
            );
        }

        if (cmds.length === 0) {
            tbody.innerHTML = `
                <tr>
                    <td colspan="4" style="text-align: center; padding: var(--sp-24); color: var(--text-muted); font-size: var(--fs-12);">
                        Nenhum comando encontrado com os filtros atuais.
                    </td>
                </tr>
            `;
            return;
        }

        const isCustom = KEYMAP_SERVICE.getActivePreset() === "custom";

        let html = "";
        let currentCat = "";

        cmds.forEach(cmd => {
            if (activeCategory === "all" && cmd.category !== currentCat) {
                currentCat = cmd.category;
                const catMeta = COMMAND_CATEGORIES[currentCat];
                const catTitle = catMeta ? (catMeta.label || catMeta.name) : currentCat;
                html += `
                    <tr style="background: rgba(255,255,255,0.03);">
                        <td colspan="4" style="padding: var(--sp-6) var(--sp-12); font-weight: 700; color: var(--accent); font-size: var(--fs-11); text-transform: uppercase; letter-spacing: 0.5px;">
                            ${catTitle}
                        </td>
                    </tr>
                `;
            }

            const badgesHtml = KEYMAP_SERVICE.getShortcutBadgesHTML(cmd.id);
            const isOverridden = isCustom && KEYMAP_SERVICE.customBindings[cmd.id] !== undefined;
            const cmdDisplayName = cmd.label || cmd.name || cmd.id;

            html += `
                <tr data-cmd-id="${cmd.id}">
                    <td style="font-weight: 600; color: #fff;">
                        ${cmdDisplayName}
                        ${isOverridden ? '<span style="font-size: var(--fs-9); color: var(--accent); margin-left: var(--sp-4); background: var(--t-tint-3, color-mix(in srgb, var(--t-accent, rgb(6, 182, 212)) 15%, transparent)); padding: var(--sp-1) var(--sp-4); border-radius: 3px;">MODIFICADO</span>' : ''}
                    </td>
                    <td style="color: var(--text-secondary); font-size: var(--fs-11);">
                        ${cmd.description}
                    </td>
                    <td style="text-align: center;">
                        <button class="keymap-badge-btn btn-trigger-record" data-cmd-id="${cmd.id}" title="Clique para gravar um novo atalho">
                            ${badgesHtml}
                            <i class="fa-solid fa-pen-to-square" style="font-size: var(--fs-10); margin-left: var(--sp-4); opacity: 0.7;"></i>
                        </button>
                    </td>
                    <td style="text-align: center;">
                        <button class="btn-keymap-row-edit btn-trigger-record" data-cmd-id="${cmd.id}" title="Remapear atalho">
                            <i class="fa-solid fa-keyboard"></i>
                        </button>
                    </td>
                </tr>
            `;
        });

        tbody.innerHTML = html;

        // Binda eventos de clique para gravar atalho
        tbody.querySelectorAll(".btn-trigger-record").forEach(btn => {
            btn.addEventListener("click", (e) => {
                e.stopPropagation();
                const cmdId = btn.getAttribute("data-cmd-id");
                if (cmdId) {
                    this.openKeyRecorderModal(cmdId);
                }
            });
        });
    }

    initKeyRecorderModal() {
        const modal = document.getElementById("modal-key-recorder");
        const btnCancelX = document.getElementById("btn-cancel-key-recorder");
        const btnCancel = document.getElementById("btn-recorder-cancel");
        const btnSave = document.getElementById("btn-recorder-save");
        const lblLiveKeys = document.getElementById("lbl-recorder-live-keys");
        const conflictBox = document.getElementById("key-recorder-conflict-box");
        const conflictMsg = document.getElementById("lbl-recorder-conflict-msg");

        this._recordedCombo = null;
        this._recordingCmdId = null;

        const closeModal = () => {
            if (modal) modal.style.display = "none";
            this._recordingCmdId = null;
            this._recordedCombo = null;
        };

        if (btnCancelX) btnCancelX.addEventListener("click", closeModal);
        if (btnCancel) btnCancel.addEventListener("click", closeModal);

        if (modal) {
            modal.addEventListener("click", (e) => {
                if (e.target === modal) closeModal();
            });
        }

        const handleKeyRecord = (e) => {
            if (!this._recordingCmdId || !modal || modal.style.display === "none") return;

            // Ignora teclas modificadoras sozinhas
            if (["Control", "Shift", "Alt", "Meta"].includes(e.key)) {
                return;
            }

            e.preventDefault();
            e.stopPropagation();

            if (e.key === "Escape") {
                closeModal();
                return;
            }

            // Normaliza a combinação
            const parts = [];
            if (e.ctrlKey || e.metaKey) parts.push("Ctrl");
            if (e.altKey) parts.push("Alt");
            if (e.shiftKey) parts.push("Shift");

            let code = e.code;
            if (!code || code === "Unidentified") {
                code = e.key.length === 1 ? `Key${e.key.toUpperCase()}` : e.key;
            }
            parts.push(code);

            const combo = parts.join("+");
            this._recordedCombo = combo;

            // Exibição amigável
            if (lblLiveKeys) {
                lblLiveKeys.textContent = KEYMAP_SERVICE.formatCombo(combo);
            }

            if (btnSave) {
                btnSave.disabled = false;
            }

            // Checagem de conflitos
            const conflicts = KEYMAP_SERVICE.findConflicts(combo, this._recordingCmdId);
            if (conflicts.length > 0) {
                const confNames = conflicts.map(c => c.label || c.name || c.id).join(", ");
                if (conflictBox && conflictMsg) {
                    conflictMsg.textContent = `Atenção: Combinação já usada por: ${confNames}. Se salvar, os dois comandos ficarão com esta combinação e o que vale depende do contexto; mude o outro se quiser evitar o conflito.`;
                    conflictBox.style.display = "block";
                }
            } else {
                if (conflictBox) conflictBox.style.display = "none";
            }

            if (e.key === "Enter" && this._recordedCombo) {
                saveBinding();
            }
        };

        const saveBinding = () => {
            if (!this._recordingCmdId || !this._recordedCombo) return;

            KEYMAP_SERVICE.setCustomBinding(this._recordingCmdId, this._recordedCombo);
            const cmd = KEYMAP_SERVICE.getCommand(this._recordingCmdId);
            const cmdName = cmd ? (cmd.label || cmd.name) : this._recordingCmdId;

            if (typeof window.showToast === "function") {
                window.showToast(`Atalho para "${cmdName}" definido como ${KEYMAP_SERVICE.formatCombo(this._recordedCombo)}`, "success");
            }

            closeModal();
            this.renderKeymapCheatsheet();
            this.renderKeymapEditor(this._activeEditorCategory, this._keymapSearchQuery);

            const selectPreset = document.getElementById("select-keymap-preset");
            if (selectPreset) selectPreset.value = "custom";
        };

        if (btnSave) {
            btnSave.addEventListener("click", saveBinding);
        }

        window.addEventListener("keydown", handleKeyRecord, true);
    }

    openKeyRecorderModal(cmdId) {
        const modal = document.getElementById("modal-key-recorder");
        const lblCmdName = document.getElementById("lbl-recorder-cmd-name");
        const lblLiveKeys = document.getElementById("lbl-recorder-live-keys");
        const conflictBox = document.getElementById("key-recorder-conflict-box");
        const btnSave = document.getElementById("btn-recorder-save");

        const cmd = KEYMAP_SERVICE.getCommand(cmdId);
        if (!cmd || !modal) return;

        this._recordingCmdId = cmdId;
        this._recordedCombo = null;

        if (lblCmdName) lblCmdName.textContent = cmd.label || cmd.name || cmd.id;
        if (lblLiveKeys) lblLiveKeys.textContent = "Pressione uma tecla ou combinação (ex: Ctrl+K, S, Shift+R)...";
        if (conflictBox) conflictBox.style.display = "none";
        if (btnSave) btnSave.disabled = true;

        modal.style.display = "flex";
    }
}

// ── UTILITÁRIOS GLOBAIS DE ANIMAÇÃO FLY-TO-TASKS E EXPANSÃO DO MLD ──
window.flyToTasksAnimation = function(sourceEl, onComplete) {
    const startEl = sourceEl || document.getElementById("btn-reanalyze-failed");
    const targetEl = document.getElementById("btn-tab-tasks") || document.getElementById("sidebar-right");
    
    if (!startEl || !targetEl) {
        if (onComplete) onComplete();
        return;
    }

    const startRect = startEl.getBoundingClientRect();
    const targetRect = targetEl.getBoundingClientRect();

    const particle = document.createElement("div");
    particle.className = "fly-to-tasks-particle";
    particle.innerHTML = '<i class="fa-solid fa-arrows-rotate fa-spin"></i>';
    
    const startX = startRect.left + startRect.width / 2 - 14;
    const startY = startRect.top + startRect.height / 2 - 14;
    const targetX = targetRect.left + targetRect.width / 2 - 14;
    const targetY = targetRect.top + targetRect.height / 2 - 14;

    particle.style.left = `${startX}px`;
    particle.style.top = `${startY}px`;
    document.body.appendChild(particle);

    const midY = Math.min(startY, targetY) - 50;

    const animation = particle.animate([
        {
            transform: `translate3d(0px, 0px, 0px) scale(1)`,
            opacity: 1
        },
        {
            transform: `translate3d(${(targetX - startX) * 0.5}px, ${midY - startY}px, 0px) scale(1.3)`,
            opacity: 0.95
        },
        {
            transform: `translate3d(${targetX - startX}px, ${targetY - startY}px, 0px) scale(0.3)`,
            opacity: 0.1
        }
    ], {
        duration: 550,
        easing: "cubic-bezier(0.2, 0.8, 0.2, 1)"
    });

    animation.onfinish = () => {
        particle.remove();
        if (targetEl) {
            targetEl.classList.add("tasks-tab-pulse");
            setTimeout(() => targetEl.classList.remove("tasks-tab-pulse"), 400);
        }
        if (onComplete) onComplete();
    };
};

window.openTasksDrawerAndSwitchTab = function() {
    // 1. Se a sidebar da direita (MLD) estiver recolhida, abre
    if (window.expandRightPanel) {
        window.expandRightPanel();
    } else {
        const sidebarRight = document.getElementById("sidebar-right");
        const reopenRight = document.getElementById("reopen-right");
        if (sidebarRight && sidebarRight.classList.contains("collapsed")) {
            sidebarRight.classList.remove("collapsed");
            if (reopenRight) reopenRight.style.display = "none";
            window.dispatchEvent(new Event("resize"));
        }
    }
    // 2. Alterna para a aba de Tarefas
    const btnTabTasks = document.getElementById("btn-tab-tasks");
    if (btnTabTasks) {
        btnTabTasks.click();
    }
    if (STATE && STATE.emit) {
        STATE.emit("rightTabChanged", "tasks");
    }
};

/**
 * Utilitário puro de extração de timestamp a partir de lista ou seleção de spans (.word-span).
 * @param {Array<HTMLElement|Object>} wordSpans
 */
export function extractWordRangeFromSpans(wordSpans) {
    if (!Array.isArray(wordSpans) || wordSpans.length === 0) return null;
    const first = wordSpans[0];
    const last = wordSpans[wordSpans.length - 1];
    const inSec = parseFloat(first.dataset?.start ?? (first.getAttribute ? first.getAttribute("data-start") : null) ?? first.start_time ?? 0);
    const outSec = parseFloat(last.dataset?.end ?? (last.getAttribute ? last.getAttribute("data-end") : null) ?? last.end_time ?? inSec);
    const words = wordSpans.map(w => w.textContent || w.word || "").join(" ").trim();
    return {
        inSec,
        outSec,
        duration: Math.max(0, outSec - inSec),
        wordCount: wordSpans.length,
        text: words
    };
}

/**
 * Utilitário de detecção de concorrência/sobreposição de fala e roteamento para pistas de áudio.
 * @param {Object} dialogue - Diálogo a avaliar
 * @param {Object} [prevDialogue] - Diálogo imediatamente anterior
 * @returns {{ isConcurrent: boolean, audioTrackId: string, speakerOrder: number }}
 */
export function detectConcurrentSpeakerTrack(dialogue, prevDialogue) {
    if (!prevDialogue) return { isConcurrent: false, audioTrackId: "A1", speakerOrder: 1 };
    const isOverlapping = dialogue.start_time < prevDialogue.end_time && dialogue.speaker_id !== prevDialogue.speaker_id;
    return {
        isConcurrent: isOverlapping,
        audioTrackId: isOverlapping ? "A2" : "A1",
        speakerOrder: isOverlapping ? 2 : 1
    };
}
