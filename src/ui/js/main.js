import { STATE } from "./state.js";
import { CapIAuAPI } from "./api.js";
import { VideoPlayer, formatTimecode } from "./player.js";
import { LibraryManager } from "./library.js?v=14";
import { PanelsManager } from "./panels.js?v=16";
import { ChatManager } from "./chat.js";
import { ProjectsManager } from "./projects.js";
import { WelcomeHub } from "./welcomeHub.js";
import { FaceManager } from "./faces.js";
import { EntityManager } from "./entities.js";
import { WorkspaceManager, getActiveElement } from "./workspaceManager.js";
import { DockDragController } from "./dockDrag.js";
import { PopoutRestorer } from "./popoutRestore.js";
import { TabPanels, tabFromButtonValue } from "./tabPanels.js";
import { SettingsPanelManager } from "./settingsPanel.js";
import { ThemeManager } from "./themeManager.js";
import { initAutosave, triggerAutosave } from "./timelineAutosave.js";
import { initSequenceTabs } from "./sequenceTabs.js";
import { initExportVideoPanel } from "./exportVideo.js";
import { initLotesPainel } from "./lotesPainel.js";
import { initElencoPainel } from "./elencoPainel.js";
import { CREDITS_NORMALIZER } from "./creditsNormalizer.js";
import { LOG_MANAGER } from "./logManager.js";
import { initTabsCustomization, setTabVisibility } from "./tabsCustomization.js";
import { initHeaderMenus } from "./headerMenus.js";
import { PanelRail } from "./panelRail.js";
import { AppearanceWindow } from "./appearanceWindow.js";
import { TEXT_AI_ENGINE } from "./textAIEngine.js";
import { destacarExata, pedeBuscaExata, resumoExata } from "./buscaExata.js";
import { TITLES_TAB } from "./titlesTab.js";
import { LEGENDAS_UI } from "./legendasUI.js";
import { tempoCurto } from "./falasInspetor.js";
import { carregarFontesDoProjeto } from "./fontManager.js";
import { RENDER_CACHE_MANAGER } from "./renderCache.js";
import { showPromptDialog, showConfirmModal } from "./dialogs.js";
import { initSequenceIndex } from "./sequenceIndex.js";
import { DOC_READER, initDocReader } from "./docReader.js";
import { initWebMCP } from "./webmcp.js";
import { arrastavelParaTimeline, midiaDeFala, instalarTrechoNaMao } from "./arrasteTimeline.js";

// Função para destacar os termos da busca com <mark>
function highlightTerms(text, query) {
    if (!query) return text;
    const terms = query.toLowerCase().split(/\s+/).filter(t => t.trim().length > 2);
    if (terms.length === 0) return text;
    
    let highlightedText = text;
    terms.forEach(term => {
        const escapedTerm = term.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');
        const regex = new RegExp(`(${escapedTerm})(?![^<]*>)`, "gi");
        highlightedText = highlightedText.replace(regex, `<mark class="search-highlight">$1</mark>`);
    });
    return highlightedText;
}

/** Abre a transcrição do vídeo ativo na fala daquele tempo, esperando ela carregar. */
function highlightAndScrollToDialogue(startTime, prazo = Date.now() + 10000) {
    const btnTabTranscript = document.getElementById("btn-tab-transcript");
    if (btnTabTranscript) btnTabTranscript.click();

    const videoId = STATE.activeVideo?.id;
    const quandoCarregar = () => {
        if (STATE.activeVideo?.id !== videoId || Date.now() > prazo) return; // trocou de vídeo ou não há fala
        if (STATE.activeTranscriptVideoId !== videoId) {
            setTimeout(quandoCarregar, 100);
            return;
        }
        const blocks = document.querySelectorAll(".transcript-bubble");
        let targetBlock = null;
        let minDiff = Infinity;
        
        blocks.forEach(b => {
            const idx = b.getAttribute("data-dialogue-index");
            if (idx !== null) {
                const d = STATE.activeTranscript[idx];
                if (d) {
                    // Dentro da fala vale 0: num bloco longo, o começo pode estar bem antes
                    const diff = Math.max(d.start_time - startTime, startTime - d.end_time, 0);
                    if (diff < minDiff) {
                        minDiff = diff;
                        targetBlock = b;
                    }
                }
            }
        });
        
        if (targetBlock) {
            targetBlock.scrollIntoView({ behavior: "smooth", block: "center" });
            targetBlock.classList.add("highlight-glow");
            setTimeout(() => {
                targetBlock.classList.remove("highlight-glow");
            }, 3000);
        }
    };
    setTimeout(quandoCarregar, 100);
}

const SEARCH_STATE = {
    query: "",
    exata: null, // totais da busca por palavras exatas; null na busca semântica
    offset: 0,
    limit: 30,
    hasMore: true,
    isLoading: false,
    loadedResults: [],
    indexStatus: "ok",
    indexWarning: null,
    activeMediaFilter: "",
    activeContextFilters: new Set(),
    aiCategories: null,
    activeAiCategory: null,
    showAllTags: false,
    playlistItems: [],
    playlistIndex: -1,
    autoplaySeq: false,
    photoTimer: null,
    playbackActiveItemStarted: false
};

let searchPreviewTimeout = null;
// Guardado por referência: com a Busca destacada o popover vai para a janela dela.
let searchPreviewPopover = null;

function showSearchResultPreview(r, card) {
    if (searchPreviewTimeout) clearTimeout(searchPreviewTimeout);
    
    searchPreviewTimeout = setTimeout(() => {
        const doc = card.ownerDocument || document;
        const win = doc.defaultView || window;
        let popover = searchPreviewPopover;
        if (!popover) {
            popover = document.createElement("div");
            popover.id = "search-result-context-popover";
            popover.style.position = "fixed";
            popover.style.zIndex = "10010";
            popover.style.background = "var(--t-surface-1, rgba(10, 8, 14, 0.95))";
            popover.style.border = "1px solid rgba(6, 182, 212, 0.5)";
            popover.style.borderRadius = "12px";
            popover.style.boxShadow = "0 10px 40px rgba(0,0,0,0.8)";
            popover.style.padding = "10px";
            popover.style.width = "320px";
            popover.style.display = "flex";
            popover.style.flexDirection = "column";
            popover.style.gap = "8px";
            popover.style.pointerEvents = "none";
            searchPreviewPopover = popover;
        }
        if (popover.ownerDocument !== doc || !popover.isConnected) {
            doc.body.appendChild(doc.adoptNode(popover));
        }
        
        const cardRect = card.getBoundingClientRect();
        let left = cardRect.right + 15;
        if (left + 340 > win.innerWidth) {
            left = cardRect.left - 340; 
        }
        let top = cardRect.top + (cardRect.height - 240) / 2;
        if (top < 10) top = 10;
        if (top + 240 > win.innerHeight) top = win.innerHeight - 250;
        
        popover.style.left = `${left}px`;
        popover.style.top = `${top}px`;
        popover.style.display = "flex";
        
        const mediaType = r.payload.media_type || "interview";
        const isPhoto = mediaType === "photo";
        
        popover.innerHTML = `
            <div style="font-size:var(--fs-10); color:var(--text-secondary); text-transform:uppercase; font-weight:600; display:flex; align-items:center; gap:var(--sp-4);">
                <i class="fa-solid fa-eye" style="color:var(--accent);"></i> Preview da Busca
            </div>
            <div id="search-popover-media" style="width:100%; height:180px; border-radius:6px; overflow:hidden; background:#000; position:relative; display:flex; align-items:center; justify-content:center;">
                <div class="loading-state-text" style="font-size:var(--fs-11); color:var(--text-muted);">Carregando preview...</div>
            </div>
            <div style="font-size:var(--fs-10); color:var(--text-muted); text-align:center; font-style:italic; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">
                ${isPhoto ? `Foto: ${r.payload.filename || 'Original'}` : `Vídeo: ${r.payload.filename || 'Original'}`}
            </div>
        `;
        
        const mediaContainer = popover.querySelector("#search-popover-media");
        
        if (isPhoto) {
            const photoId = r.payload.photo_id;
            const photo = STATE.allPhotos.find(p => p.id === photoId);
            let src = r.payload.proxy_path || r.payload.filepath;
            if (!src && photo) {
                src = photo.proxy_path || photo.filepath;
            }
            if (!src) {
                src = `/originals/${r.payload.filename || `foto_set_${photoId}.jpg`}`;
            }
            mediaContainer.innerHTML = `<img src="${src}" style="width:100%; height:100%; object-fit:contain;">`;
        } else {
            const vidId = r.payload.video_id;
            const video = STATE.allVideos.find(v => v.id === vidId);
            if (!video) {
                mediaContainer.innerHTML = `<div style="font-size:var(--fs-11); color:var(--text-muted);">Vídeo não encontrado</div>`;
                return;
            }
            let src = video.proxy_path || video.filepath;
            const isRemote = src.startsWith("http") || src.startsWith("/proxies/") || src.startsWith("/");
            if (!isRemote) {
                src = `/originals/${video.filename}`;
            }
            
            const videoEl = document.createElement("video");
            videoEl.src = src;
            videoEl.style.width = "100%";
            videoEl.style.height = "100%";
            videoEl.style.objectFit = "contain";
            videoEl.muted = true;
            videoEl.playsInline = true;
            
            const startTime = r.payload.start_time || 0.0;
            const endTime = r.payload.end_time || (startTime + 5.0);
            
            videoEl.addEventListener("loadedmetadata", () => {
                videoEl.currentTime = startTime;
                videoEl.play().catch(e => console.warn("Erro ao reproduzir preview:", e));
            });
            
            videoEl.addEventListener("timeupdate", () => {
                if (videoEl.currentTime >= endTime || videoEl.currentTime >= startTime + 5.0) {
                    videoEl.currentTime = startTime;
                }
            });
            
            mediaContainer.innerHTML = "";
            mediaContainer.appendChild(videoEl);
        }
    }, 400);
}

function hideSearchResultPreview() {
    if (searchPreviewTimeout) clearTimeout(searchPreviewTimeout);
    const popover = searchPreviewPopover;
    if (popover) {
        popover.style.display = "none";
        popover.innerHTML = "";
    }
}

function updatePlaylistUI() {
    const searchRoot = getActiveElement("search-container") || document;
    const controlsDiv = searchRoot.querySelector(".search-playlist-controls");
    if (!controlsDiv) return;
    
    const statusDiv = controlsDiv.querySelector("#search-playlist-status");
    const btnPlaySeq = controlsDiv.querySelector("#btn-search-play-seq");
    
    // Remover classes ativas antigas
    SEARCH_STATE.playlistItems.forEach(item => {
        if (item.cardElement) {
            item.cardElement.classList.remove("active-playlist-item");
        }
    });
    
    if (SEARCH_STATE.playlistIndex >= 0 && SEARCH_STATE.playlistIndex < SEARCH_STATE.playlistItems.length) {
        const current = SEARCH_STATE.playlistItems[SEARCH_STATE.playlistIndex];
        if (current.cardElement) {
            current.cardElement.classList.add("active-playlist-item");
        }
        if (statusDiv) {
            statusDiv.textContent = `${SEARCH_STATE.playlistIndex + 1} de ${SEARCH_STATE.playlistItems.length}`;
        }
    } else {
        if (statusDiv) {
            statusDiv.textContent = `0 de ${SEARCH_STATE.playlistItems.length}`;
        }
    }
    
    if (btnPlaySeq) {
        if (SEARCH_STATE.autoplaySeq) {
            btnPlaySeq.innerHTML = `<i class="fa-solid fa-pause"></i> Parar`;
            btnPlaySeq.style.borderColor = "var(--color-rose)";
            btnPlaySeq.style.color = "var(--color-rose)";
        } else {
            btnPlaySeq.innerHTML = `<i class="fa-solid fa-play"></i> Autoplay`;
            btnPlaySeq.style.borderColor = "var(--border-glass)";
            btnPlaySeq.style.color = "var(--text-secondary)";
        }
    }
}

function playSearchPlaylistItem(index) {
    if (SEARCH_STATE.photoTimer) clearTimeout(SEARCH_STATE.photoTimer);
    SEARCH_STATE.playbackActiveItemStarted = false;
    
    if (index < 0 || index >= SEARCH_STATE.playlistItems.length) {
        SEARCH_STATE.autoplaySeq = false;
        SEARCH_STATE.playlistIndex = -1;
        updatePlaylistUI();
        return;
    }
    
    SEARCH_STATE.playlistIndex = index;
    updatePlaylistUI();
    
    const item = SEARCH_STATE.playlistItems[index];
    
    if (item.cardElement) {
        item.cardElement.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
    
    if (item.media_type === "photo") {
        const photo = STATE.allPhotos.find(p => p.id === item.photo_id);
        if (photo) {
            if (SEARCH_STATE.autoplaySeq || STATE.openPhotosInPlayer) {
                if (window.libraryManager && window.libraryManager.lightbox) {
                    window.libraryManager.closeLightbox();
                }
                STATE.activePhoto = photo;
            } else {
                STATE.currentPhotoList = STATE.allPhotos;
                STATE.currentPhotoIndex = STATE.allPhotos.indexOf(photo);
                const btnTabPhotos = document.querySelector('[data-tab="tab-media"]');
                if (btnTabPhotos) btnTabPhotos.click();
                if (window.libraryManager) {
                    window.libraryManager.openLightbox(photo);
                }
            }
        }
        
        if (SEARCH_STATE.autoplaySeq) {
            SEARCH_STATE.photoTimer = setTimeout(() => {
                playNextSearchItem();
            }, 4000);
        }
    } else {
        if (window.libraryManager && window.libraryManager.lightbox) {
            window.libraryManager.closeLightbox();
        }
        
        const targetVid = STATE.allVideos.find(v => v.id === item.video_id);
        if (targetVid) {
            STATE.activeVideo = targetVid;
            setTimeout(() => {
                const playerEl = document.getElementById("source-video");
                if (playerEl) {
                    playerEl.currentTime = item.start_time || 0;
                    playerEl.play().catch(err => console.warn("Autoplay block:", err));
                }
            }, 350);
        }
    }
}

function playNextSearchItem() {
    playSearchPlaylistItem(SEARCH_STATE.playlistIndex + 1);
}

function playPrevSearchItem() {
    playSearchPlaylistItem(SEARCH_STATE.playlistIndex - 1);
}

function extractContextFilters() {
    const speakers = new Set();
    const tags = new Set();
    SEARCH_STATE.loadedResults.forEach(r => {
        const payload = r.payload;
        if (payload.speaker_id) {
            speakers.add(payload.speaker_id);
        }
        if (payload.tags && Array.isArray(payload.tags)) {
            payload.tags.forEach(t => tags.add(t));
        }
    });
    return { speakers: Array.from(speakers), tags: Array.from(tags) };
}

function updateContextPills() {
    const searchRoot = getActiveElement("search-container") || document;
    const container = searchRoot.querySelector(".context-filters-container");
    if (!container) return;
    
    container.innerHTML = "";
    
    // Se temos categorias da IA, renderizar as categorias da IA
    if (SEARCH_STATE.aiCategories && SEARCH_STATE.aiCategories.categories) {
        const categories = SEARCH_STATE.aiCategories.categories;
        const limit = 7;
        const hasMoreCats = categories.length > limit;
        const visibleCats = SEARCH_STATE.showAllTags ? categories : categories.slice(0, limit);

        visibleCats.forEach(cat => {
            const isActive = SEARCH_STATE.activeAiCategory === cat.name;
            const pill = document.createElement("div");
            pill.className = `context-pill ${isActive ? 'active' : ''}`;
            pill.style.borderColor = "rgba(139, 92, 246, 0.4)"; // Lilás para IA
            pill.innerHTML = `<i class="fa-solid fa-lightbulb"></i> ${cat.name}`;
            pill.addEventListener("click", () => {
                if (SEARCH_STATE.activeAiCategory === cat.name) {
                    SEARCH_STATE.activeAiCategory = null;
                } else {
                    SEARCH_STATE.activeAiCategory = cat.name;
                    // Limpar filtros de tags tradicionais para não conflitar
                    SEARCH_STATE.activeContextFilters.clear();
                }
                updateContextPills();
                applyFiltersAndRenderCards();
            });
            container.appendChild(pill);
        });

        // Botão de toggle Mais/Menos para IA
        if (hasMoreCats) {
            const togglePill = document.createElement("div");
            togglePill.className = "context-pill";
            togglePill.style.borderColor = "#c084fc";
            togglePill.style.color = "#c084fc";
            togglePill.style.fontWeight = "600";
            if (SEARCH_STATE.showAllTags) {
                togglePill.innerHTML = `<i class="fa-solid fa-minus"></i> Menos`;
            } else {
                togglePill.innerHTML = `<i class="fa-solid fa-plus"></i> Mais (${categories.length - limit})`;
            }
            togglePill.addEventListener("click", () => {
                SEARCH_STATE.showAllTags = !SEARCH_STATE.showAllTags;
                updateContextPills();
            });
            container.appendChild(togglePill);
        }
        
        // Adicionar botão de limpar categorização IA
        const clearPill = document.createElement("div");
        clearPill.className = "context-pill";
        clearPill.innerHTML = `<i class="fa-solid fa-xmark"></i> Limpar IA`;
        clearPill.addEventListener("click", () => {
            SEARCH_STATE.aiCategories = null;
            SEARCH_STATE.activeAiCategory = null;
            SEARCH_STATE.showAllTags = false;
            updateContextPills();
            applyFiltersAndRenderCards();
        });
        container.appendChild(clearPill);
        
    } else {
        // Renderizar tags e falantes tradicionais
        const { speakers, tags } = extractContextFilters();
        
        // Unir falantes e tags em uma lista unificada
        const items = [];
        speakers.forEach(sp => {
            items.push({ type: "speaker", value: sp });
        });
        tags.forEach(tg => {
            items.push({ type: "tag", value: tg });
        });
        
        const limit = 7;
        const hasMoreTags = items.length > limit;
        const visibleItems = SEARCH_STATE.showAllTags ? items : items.slice(0, limit);
        
        visibleItems.forEach(item => {
            const pill = document.createElement("div");
            if (item.type === "speaker") {
                const isActive = SEARCH_STATE.activeContextFilters.has(item.value);
                pill.className = `context-pill ${isActive ? 'active' : ''}`;
                pill.innerHTML = `<i class="fa-solid fa-user"></i> ${item.value}`;
                pill.addEventListener("click", () => {
                    if (SEARCH_STATE.activeContextFilters.has(item.value)) {
                        SEARCH_STATE.activeContextFilters.delete(item.value);
                    } else {
                        SEARCH_STATE.activeContextFilters.add(item.value);
                    }
                    updateContextPills();
                    applyFiltersAndRenderCards();
                });
            } else {
                const isActive = SEARCH_STATE.activeContextFilters.has(item.value);
                pill.className = `context-pill ${isActive ? 'active' : ''}`;
                pill.innerHTML = `<i class="fa-solid fa-tag"></i> ${item.value}`;
                pill.addEventListener("click", () => {
                    if (SEARCH_STATE.activeContextFilters.has(item.value)) {
                        SEARCH_STATE.activeContextFilters.delete(item.value);
                    } else {
                        SEARCH_STATE.activeContextFilters.add(item.value);
                    }
                    updateContextPills();
                    applyFiltersAndRenderCards();
                });
            }
            container.appendChild(pill);
        });
        
        // Botão de toggle Mais/Menos
        if (hasMoreTags) {
            const togglePill = document.createElement("div");
            togglePill.className = "context-pill";
            togglePill.style.borderColor = "var(--accent)";
            togglePill.style.color = "var(--accent)";
            togglePill.style.fontWeight = "600";
            if (SEARCH_STATE.showAllTags) {
                togglePill.innerHTML = `<i class="fa-solid fa-minus"></i> Menos`;
            } else {
                togglePill.innerHTML = `<i class="fa-solid fa-plus"></i> Mais (${items.length - limit})`;
            }
            togglePill.addEventListener("click", () => {
                SEARCH_STATE.showAllTags = !SEARCH_STATE.showAllTags;
                updateContextPills();
            });
            container.appendChild(togglePill);
        }
        
        // Adicionar botão "Agrupar com IA" se tivermos resultados
        if (SEARCH_STATE.loadedResults.length > 0) {
            const aiBtn = document.createElement("button");
            aiBtn.className = "btn-ai-categorize";
            aiBtn.innerHTML = `<i class="fa-solid fa-wand-magic-sparkles"></i> Agrupar com IA`;
            aiBtn.addEventListener("click", runAiCategorization);
            container.appendChild(aiBtn);
        }
    }
}

async function runAiCategorization() {
    const searchRoot = getActiveElement("search-container") || document;
    const btn = searchRoot.querySelector(".btn-ai-categorize");
    if (!btn || SEARCH_STATE.isLoading || SEARCH_STATE.loadedResults.length === 0) return;
    
    btn.classList.add("loading");
    btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> Agrupando...`;
    
    try {
        const itemsToCategorize = SEARCH_STATE.loadedResults.map(r => ({
            id: r.id,
            media_type: r.payload.media_type || "interview",
            text: r.payload.text || ""
        }));
        
        const data = await CapIAuAPI.categorizeSearchResults(SEARCH_STATE.query, itemsToCategorize);
        if (data && data.categories && data.categories.length > 0) {
            SEARCH_STATE.aiCategories = data;
            updateContextPills();
        } else {
            alert("Não foi possível gerar categorias com IA. Verifique as configurações da API.");
        }
    } catch (err) {
        console.error("Erro na categorização IA:", err);
        alert("Erro na categorização IA: " + err.message);
    } finally {
        btn.classList.remove("loading");
        btn.innerHTML = `<i class="fa-solid fa-wand-magic-sparkles"></i> Agrupar com IA`;
    }
}

/** Texto do resultado com as palavras marcadas: as posições exatas ou os termos da consulta. */
function destacarResultado(item) {
    return SEARCH_STATE.exata
        ? destacarExata(item.text || "", item.destaques, escapeHtml)
        : highlightTerms(item.text || "", SEARCH_STATE.query);
}

/** Rótulo e ícone de cada tipo de documento do projeto (mesmos valores do seletor de importação). */
const TIPOS_DE_DOCUMENTO = {
    script: ["Roteiro", "fa-scroll"],
    outline: ["Pauta", "fa-list-ol"],
    credits: ["Ficha técnica", "fa-file-lines"],
    notes: ["Notas de produção", "fa-clipboard"],
    other: ["Documento", "fa-file-lines"],
};

/** Instante da fala no resultado: a busca exata começa o trecho um pouco antes das palavras. */
function tempoDaFala(item) {
    return item.fala_em ?? item.start_time;
}

/** Primeira página da consulta atual, no modo em que ela está (semântico ou exato). */
async function fetchSearchFirstPage() {
    const { query, activeMediaFilter, limit } = SEARCH_STATE;
    if (SEARCH_STATE.exata) {
        const data = await CapIAuAPI.searchExata(query, STATE.currentProjectId, activeMediaFilter);
        SEARCH_STATE.exata = data;
        SEARCH_STATE.hasMore = false; // a lista exata vem inteira
        return data;
    }
    const data = await CapIAuAPI.search(query, STATE.currentProjectId, activeMediaFilter, limit, 0);
    if ((data.results || []).length < limit) SEARCH_STATE.hasMore = false;
    return data;
}

function applyFiltersAndRenderCards() {
    const searchContainer = getActiveElement("search-container");
    if (!searchContainer) return;
    
    const resultsList = searchContainer.querySelector(".search-results-list");
    if (!resultsList) return;
    
    resultsList.innerHTML = "";

    const resumo = searchContainer.querySelector(".search-exata-resumo");
    if (resumo) resumo.textContent = SEARCH_STATE.exata ? resumoExata(SEARCH_STATE.exata) : "";
    
    // 1. Limpar a playlist de busca
    SEARCH_STATE.playlistItems = [];
    
    // Filtragem
    let filtered = SEARCH_STATE.loadedResults;
    
    // 1. Filtro por Tipo de Mídia ("person" não é mídia: o servidor já devolve só rosto, fala e citação)
    if (SEARCH_STATE.activeMediaFilter && SEARCH_STATE.activeMediaFilter !== "person") {
        filtered = filtered.filter(r => {
            let mType = r.payload.media_type || "interview";
            if (mType === "video") mType = "interview";
            return mType === SEARCH_STATE.activeMediaFilter;
        });
    }
    
    // 2. Filtro por Categoria IA
    if (SEARCH_STATE.activeAiCategory && SEARCH_STATE.aiCategories) {
        const catObj = SEARCH_STATE.aiCategories.categories.find(c => c.name === SEARCH_STATE.activeAiCategory);
        if (catObj) {
            filtered = filtered.filter(r => catObj.result_ids.includes(r.id));
        }
    }
    
    // 3. Filtros Contextuais Tradicionais
    if (SEARCH_STATE.activeContextFilters.size > 0) {
        filtered = filtered.filter(r => {
            const payload = r.payload;
            const speaker = payload.speaker_id;
            const itemTags = payload.tags || [];
            
            if (speaker && SEARCH_STATE.activeContextFilters.has(speaker)) {
                return true;
            }
            return itemTags.some(t => SEARCH_STATE.activeContextFilters.has(t));
        });
    }
    
    // Exibir alerta proeminente se o índice Qdrant estiver indisponível
    if (SEARCH_STATE.indexStatus && SEARCH_STATE.indexStatus !== "ok") {
        const banner = document.createElement("div");
        banner.className = "index-warning-banner";
        banner.style.background = "rgba(244, 63, 94, 0.15)";
        banner.style.border = "1px solid var(--color-rose)";
        banner.style.borderRadius = "6px";
        banner.style.padding = "10px 12px";
        banner.style.marginBottom = "12px";
        banner.style.fontSize = "var(--fs-11)";
        banner.style.color = "#fca5a5";
        banner.style.lineHeight = "1.4";
        banner.innerHTML = `
            <div style="font-weight: 700; font-size: var(--fs-12); display: flex; align-items: center; gap: var(--sp-6); margin-bottom: var(--sp-4); color: var(--color-rose);">
                <i class="fa-solid fa-triangle-exclamation"></i> Índice de Busca Indisponível
            </div>
            <div>${escapeHtml(SEARCH_STATE.indexWarning || "Provavelmente há outra instância do app aberta (lock do Qdrant).")}</div>
        `;
        resultsList.appendChild(banner);
    }
    
    if (filtered.length === 0) {
        if (!SEARCH_STATE.indexStatus || SEARCH_STATE.indexStatus === "ok") {
            resultsList.innerHTML = `
                <div class="empty-state">
                    <i class="fa-solid fa-filter-circle-xmark"></i>
                    <p>Nenhum resultado corresponde aos filtros selecionados.</p>
                </div>
            `;
        }
        const controlsDiv = searchContainer.querySelector(".search-playlist-controls");
        if (controlsDiv) controlsDiv.style.display = "none";
        return;
    }
    
    filtered.forEach(r => {
        const card = document.createElement("div");
        let mediaType = r.payload.media_type || "interview";
        if (mediaType === "video") mediaType = "interview";
        card.className = `search-result-card type-${mediaType}`;
        
        const isPhoto = mediaType === "photo";
        
        // Define score badge class
        const scorePercent = (r.score * 100).toFixed(0);
        let scoreClass = "low";
        if (r.score >= 0.8) {
            scoreClass = "high";
        } else if (r.score >= 0.5) {
            scoreClass = "medium";
        }
        const explanationTooltip = r.explanation ? `data-tooltip="${escapeHtml(r.explanation)}"` : '';
        const scoreBadge = SEARCH_STATE.exata ? "" : `<span class="match-badge ${scoreClass}" ${explanationTooltip}><i class="fa-solid fa-fire"></i> ${scorePercent}%</span>`;
        
        // Match highlights
        const highlightedText = destacarResultado(r.payload);

        if (mediaType === "doc") {
            // Trecho de documento: não toca, mas abre no Leitor de Documentos com destaque
            const [rotulo, icone] = TIPOS_DE_DOCUMENTO[r.payload.doc_type] || TIPOS_DE_DOCUMENTO.other;
            const arquivo = escapeHtml(r.payload.filename || "");
            const openPayload = (src) => ({
                char_start: src.char_start,
                char_end: src.char_end,
                para_idx: src.para_idx,
                text: src.text
            });
            card.style.cursor = "pointer";
            card.innerHTML = `
                <div class="bubble-meta" style="margin-bottom: var(--sp-4); display: flex; justify-content: space-between; align-items: center; gap: var(--sp-6);">
                    <span class="speaker-name" style="color:var(--text-secondary); font-weight:600; font-size:var(--fs-10);"><i class="fa-solid ${icone}"></i> ${rotulo}</span>
                    <div style="display:flex; align-items:center; gap:var(--sp-4);">
                        ${scoreBadge}
                        <button type="button" class="btn-open-doc-reader flat-sub-btn" data-tooltip="Abrir trecho no Leitor">Abrir no Leitor</button>
                    </div>
                </div>
                <div class="bubble-text" style="font-size:var(--fs-11); line-height:1.3;">${highlightedText}</div>
                <div style="font-size:var(--fs-9); color:var(--text-muted); margin-top:var(--sp-2); overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" data-tooltip="Documento: ${arquivo}">Documento: ${arquivo}</div>
            `;

            const openMain = () => {
                DOC_READER.openDocument(r.payload.doc_id, openPayload(r.payload));
            };
            card.addEventListener("click", openMain);
            card.querySelector(".btn-open-doc-reader")?.addEventListener("click", (e) => {
                e.stopPropagation();
                openMain();
            });

            if (Array.isArray(r.other_occurrences) && r.other_occurrences.length > 0) {
                const occWrapper = document.createElement("div");
                occWrapper.className = "occurrences-toggle-wrapper";
                occWrapper.style.marginTop = "2px";
                occWrapper.style.borderTop = "1px dashed var(--t-line-weak, rgba(255,255,255,0.08))";
                occWrapper.style.paddingTop = "2px";
                occWrapper.innerHTML = `
                    <button type="button" class="btn-toggle-occurrences" style="background: none; border: none; color: var(--accent); font-size: var(--fs-10); cursor: pointer; display: flex; align-items: center; gap: var(--sp-4); padding: var(--sp-2) 0; outline: none; font-weight: 600;">
                        <i class="fa-solid fa-chevron-down"></i> Ver mais ocorrências (${r.other_occurrences.length})
                    </button>
                    <div class="occurrences-list" style="display: none; flex-direction: column; gap: var(--sp-6); margin-top: var(--sp-6); padding-left: var(--sp-8); border-left: 2px solid var(--t-line-strong, color-mix(in srgb, var(--t-accent, rgb(6, 182, 212)) 25%, transparent));"></div>
                `;
                const toggleBtn = occWrapper.querySelector(".btn-toggle-occurrences");
                const listDiv = occWrapper.querySelector(".occurrences-list");
                toggleBtn.addEventListener("click", (e) => {
                    e.stopPropagation();
                    const isHidden = listDiv.style.display === "none";
                    listDiv.style.display = isHidden ? "flex" : "none";
                    toggleBtn.innerHTML = isHidden
                        ? `<i class="fa-solid fa-chevron-up"></i> Ocultar ocorrências (${r.other_occurrences.length})`
                        : `<i class="fa-solid fa-chevron-down"></i> Ver mais ocorrências (${r.other_occurrences.length})`;
                });
                r.other_occurrences.forEach(occ => {
                    const subCard = document.createElement("div");
                    subCard.className = "occurrence-subcard doc-occurrence-subcard";
                    const subScoreClass = occ.score >= 0.8 ? "high" : (occ.score >= 0.5 ? "medium" : "low");
                    const occLabel = Number.isInteger(occ.para_idx) ? `Parágrafo ${occ.para_idx + 1}` : "Trecho";
                    subCard.innerHTML = `
                        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: var(--sp-4);">
                            <span style="color: var(--accent); font-weight: 600; font-size: var(--fs-10); display: flex; align-items: center; gap: var(--sp-4);">
                                <i class="fa-solid fa-file-lines"></i> ${occLabel}
                            </span>
                            ${SEARCH_STATE.exata ? "" : `<span class="match-badge ${subScoreClass}" style="font-size: var(--fs-8); padding: var(--sp-1) var(--sp-4); line-height: 1;"><i class="fa-solid fa-fire"></i> ${((occ.score || 0) * 100).toFixed(0)}%</span>`}
                        </div>
                        <div style="color: var(--text-secondary); line-height: 1.3;">${destacarResultado(occ)}</div>
                    `;
                    subCard.addEventListener("click", (e) => {
                        e.stopPropagation();
                        DOC_READER.openDocument(occ.doc_id ?? r.payload.doc_id, openPayload(occ));
                    });
                    listDiv.appendChild(subCard);
                });
                card.appendChild(occWrapper);
            }

            resultsList.appendChild(card);
            return;
        }
        
        if (isPhoto) {
            const photoId = r.payload.photo_id;
            const filename = r.payload.filename || `foto_set_${photoId}.jpg`;
            const src = r.payload.proxy_path || (r.payload.filepath && (r.payload.filepath.startsWith('http') || r.payload.filepath.startsWith('/'))
                ? r.payload.filepath
                : `/originals/${filename}`);
                
            card.innerHTML = `
                <div class="search-result-layout">
                    <div style="position: relative; flex-shrink: 0;">
                        <img class="search-result-thumb" src="${src}" alt="Thumb" style="width: 50px; height: 50px; object-fit: cover; border-radius: 4px; margin-right: var(--sp-8);">
                        <button class="btn-select-similar-item" data-tooltip="Selecionar para busca por similaridade" style="position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border: none; background: rgba(0,0,0,0.65); color: var(--text-muted); font-size: var(--fs-10); cursor: pointer; display: none; align-items: center; justify-content: center; border-radius: 3px; z-index: 10;">
                            <i class="fa-regular fa-square"></i>
                        </button>
                    </div>
                    <div class="search-result-content" style="flex: 1; min-width: 0;">
                        <div class="bubble-meta" style="margin-bottom: var(--sp-2); display: flex; justify-content: space-between; align-items: center; gap: var(--sp-4);">
                            <span class="speaker-name" style="color:#f59e0b; font-weight:600; font-size:var(--fs-10);"><i class="fa-solid fa-image"></i> Foto de Set</span>
                            ${scoreBadge}
                        </div>
                        <div class="bubble-text" style="font-size:var(--fs-11); line-height:1.3;">${highlightedText}</div>
                        <div class="resultado-arquivo" style="font-size:var(--fs-9); color:var(--text-muted); margin-top:var(--sp-2); overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" data-tooltip="Arquivo: ${escapeHtml(filename)}">Arquivo: ${filename}</div>
                    </div>
                </div>
            `;
            arrastavelParaTimeline(card, () => ({
                type: "photo", id: photoId, title: filename, filename,
                duration: 5, inTime: 0, outTime: 5, effectiveDuration: 5
            }));
            
            const selectBtn = card.querySelector(".btn-select-similar-item");
            if (selectBtn) {
                selectBtn.addEventListener("click", (e) => {
                    e.stopPropagation();
                    e.preventDefault();
                    window.toggleSelectSimilarItem("photo", photoId, filename, card);
                });
            }
 
            const isSelected = window.selectedSimilarItems && window.selectedSimilarItems.some(item => item.kind === "photo" && item.id === photoId);
            if (isSelected) {
                card.classList.add("selected-for-similar");
                const selectIcon = selectBtn ? selectBtn.querySelector("i") : null;
                if (selectIcon) {
                    selectIcon.className = "fa-solid fa-square-check";
                    selectIcon.style.color = "var(--accent)";
                }
            }
            
            // Adicionar à playlist
            const playlistItem = {
                id: r.id,
                media_type: mediaType,
                video_id: null,
                photo_id: photoId,
                start_time: 0.0,
                end_time: 0.0,
                text: r.payload.text || "",
                filename: filename,
                score: r.score,
                cardElement: card
            };
            SEARCH_STATE.playlistItems.push(playlistItem);
            
            card.addEventListener("click", () => {
                const idx = SEARCH_STATE.playlistItems.findIndex(item => item.id === r.id);
                if (idx !== -1) {
                    playSearchPlaylistItem(idx);
                }
            });
            
        } else {
            const isInterview = mediaType === "interview";
            const icon = isInterview ? "fa-microphone" : "fa-video";
            const color = isInterview ? "var(--accent)" : "var(--color-violet)";
            const title = isInterview ? (r.payload.speaker_id || "Entrevistado") : "Bastidores B-Roll";
            const timecode = tempoCurto(formatTimecode(r.payload.start_time || 0));
            const duracao = ((r.payload.end_time || 0) - (r.payload.start_time || 0)).toFixed(1);
            const vidId = r.payload.video_id;
            
            let videoFilename = "Vídeo";
            let videoDisplayTitle = "Vídeo";
            const foundVid = STATE.allVideos.find(v => v.id === vidId);
            if (foundVid) {
                videoFilename = foundVid.filename;
                videoDisplayTitle = foundVid.title || foundVid.filename;
            }
            
            card.classList.add("resultado-fala");
            arrastavelParaTimeline(card, () => midiaDeFala({
                videoId: vidId, inicio: r.payload.start_time || 0, fim: r.payload.end_time || 0,
                texto: isInterview ? r.payload.text : videoDisplayTitle, falante: isInterview ? r.payload.speaker_id : null
            }));
            card.innerHTML = `
                <div class="resultado-topo">
                    <span class="bubble-time">${timecode}</span>
                    <span class="speaker-name" style="color:${color};" data-tooltip="${escapeHtml(title)}"><i class="fa-solid ${icon}"></i> ${escapeHtml(title)}</span>
                    <span class="resultado-video" data-tooltip="Vídeo: ${escapeHtml(videoDisplayTitle)} (${duracao}s)">${escapeHtml(videoDisplayTitle)}</span>
                    <div class="resultado-acoes">
                        ${scoreBadge}
                        <button class="btn-select-similar-item" data-tooltip="Selecionar para busca por similaridade" style="display:none;"><i class="fa-regular fa-square"></i></button>
                        <button class="view-context-btn" data-tooltip="Ver no Contexto"><i class="fa-solid fa-eye"></i></button>
                    </div>
                </div>
                <div class="bubble-text" style="font-size:var(--fs-11); line-height:1.3;">${highlightedText}</div>
                ${r.payload.match_source === "mention" && r.explanation ? `<div class="resultado-porque" style="font-size:var(--fs-9); color:var(--accent); margin-top:var(--sp-2);">${escapeHtml(r.explanation)}</div>` : ""}
            `;
            
            const selectBtn = card.querySelector(".btn-select-similar-item");
            if (selectBtn) {
                selectBtn.addEventListener("click", (e) => {
                    e.stopPropagation();
                    e.preventDefault();
                    window.toggleSelectSimilarItem("video", vidId, videoDisplayTitle, card, r.payload.start_time, r.payload.media_type || null);
                });
            }
 
            const isSelected = window.selectedSimilarItems && window.selectedSimilarItems.some(item => 
                item.kind === "video" && item.id === vidId && item.timestamp === r.payload.start_time
            );
            if (isSelected) {
                card.classList.add("selected-for-similar");
                const selectIcon = selectBtn ? selectBtn.querySelector("i") : null;
                if (selectIcon) {
                    selectIcon.className = "fa-solid fa-square-check";
                    selectIcon.style.color = "var(--accent)";
                }
            }
            
            // Adicionar à playlist
            const playlistItem = {
                id: r.id,
                media_type: mediaType,
                video_id: vidId,
                photo_id: null,
                start_time: r.payload.start_time || 0.0,
                end_time: r.payload.end_time || 0.0,
                text: r.payload.text || "",
                filename: videoFilename,
                score: r.score,
                cardElement: card
            };
            SEARCH_STATE.playlistItems.push(playlistItem);
            
            card.addEventListener("click", () => {
                const idx = SEARCH_STATE.playlistItems.findIndex(item => item.id === r.id);
                if (idx !== -1) {
                    playSearchPlaylistItem(idx);
                }
            });
            
            const viewBtn = card.querySelector(".view-context-btn");
            if (viewBtn) {
                viewBtn.addEventListener("click", (e) => {
                    e.stopPropagation();
                    const targetVid = STATE.allVideos.find(v => v.id === vidId);
                    if (targetVid) {
                        STATE.activeVideo = targetVid;
                        highlightAndScrollToDialogue(tempoDaFala(r.payload));
                    }
                });
            }

            // Outras ocorrências
            if (r.other_occurrences && r.other_occurrences.length > 0) {
                const occWrapper = document.createElement("div");
                occWrapper.className = "occurrences-toggle-wrapper";
                occWrapper.style.marginTop = "2px";
                occWrapper.style.borderTop = "1px dashed var(--t-line-weak, rgba(255,255,255,0.08))";
                occWrapper.style.paddingTop = "2px";
                
                occWrapper.innerHTML = `
                    <button class="btn-toggle-occurrences" style="background: none; border: none; color: var(--accent); font-size: var(--fs-10); cursor: pointer; display: flex; align-items: center; gap: var(--sp-4); padding: var(--sp-2) 0; outline: none; font-weight: 600;">
                        <i class="fa-solid fa-chevron-down"></i> Ver mais ocorrências (${r.other_occurrences.length})
                    </button>
                    <div class="occurrences-list" style="display: none; flex-direction: column; gap: var(--sp-6); margin-top: var(--sp-6); padding-left: var(--sp-8); border-left: 2px solid var(--t-line-strong, color-mix(in srgb, var(--t-accent, rgb(6, 182, 212)) 25%, transparent));">
                    </div>
                `;
                
                const toggleBtn = occWrapper.querySelector(".btn-toggle-occurrences");
                const listDiv = occWrapper.querySelector(".occurrences-list");
                
                toggleBtn.addEventListener("click", (e) => {
                    e.stopPropagation(); // Evitar disparar o play do card principal
                    const isHidden = listDiv.style.display === "none";
                    listDiv.style.display = isHidden ? "flex" : "none";
                    
                    if (isHidden) {
                        toggleBtn.innerHTML = `<i class="fa-solid fa-chevron-up"></i> Ocultar ocorrências (${r.other_occurrences.length})`;
                    } else {
                        toggleBtn.innerHTML = `<i class="fa-solid fa-chevron-down"></i> Ver mais ocorrências (${r.other_occurrences.length})`;
                    }
                });
                
                r.other_occurrences.forEach(occ => {
                    const subCard = document.createElement("div");
                    subCard.className = "occurrence-subcard";
                    subCard.style.background = "rgba(255,255,255,0.01)";
                    subCard.style.border = "1px solid var(--t-line-weak, rgba(255,255,255,0.03))";
                    subCard.style.borderRadius = "4px";
                    subCard.style.padding = "4px 6px";
                    subCard.style.fontSize = "var(--fs-10)";
                    subCard.style.cursor = "pointer";
                    subCard.style.transition = "background 0.2s";
                    
                    let subScoreClass = "low";
                    if (occ.score >= 0.8) {
                        subScoreClass = "high";
                    } else if (occ.score >= 0.5) {
                        subScoreClass = "medium";
                    }
                    
                    subCard.innerHTML = `
                        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: var(--sp-4);">
                            <span style="color: var(--accent); font-weight: 600; font-size: var(--fs-10); display: flex; align-items: center; gap: var(--sp-4);">
                                <i class="fa-solid fa-circle-play"></i> ${formatTimecode(occ.start_time)}
                            </span>
                            <div style="display: flex; gap: var(--sp-6); align-items: center;">
                                ${SEARCH_STATE.exata ? "" : `<span class="match-badge ${subScoreClass}" style="font-size: var(--fs-8); padding: var(--sp-1) var(--sp-4); line-height: 1;"><i class="fa-solid fa-fire"></i> ${(occ.score * 100).toFixed(0)}%</span>`}
                                <button class="view-occ-context-btn" data-tooltip="Ver no Contexto" style="background:none; border:none; color:var(--accent); cursor:pointer; font-size:var(--fs-10); padding:var(--sp-2); display:flex; align-items:center; justify-content:center;">
                                    <i class="fa-solid fa-eye"></i>
                                </button>
                            </div>
                        </div>
                        <div style="color: var(--text-secondary); line-height: 1.3;">${destacarResultado(occ)}</div>
                    `;
                    
                    // Adicionar à playlist
                    arrastavelParaTimeline(subCard, () => midiaDeFala({
                        videoId: vidId, inicio: occ.start_time || 0, fim: occ.end_time || 0,
                        texto: isInterview ? occ.text : videoDisplayTitle, falante: isInterview ? r.payload.speaker_id : null
                    }));

                    const subPlaylistItem = {
                        id: occ.id,
                        media_type: mediaType,
                        video_id: vidId,
                        photo_id: null,
                        start_time: occ.start_time || 0.0,
                        end_time: occ.end_time || 0.0,
                        text: occ.text || "",
                        filename: videoFilename,
                        score: occ.score,
                        cardElement: subCard
                    };
                    SEARCH_STATE.playlistItems.push(subPlaylistItem);
                    
                    subCard.addEventListener("click", (e) => {
                        e.stopPropagation(); // Evitar disparar o play do card principal
                        const idx = SEARCH_STATE.playlistItems.findIndex(item => item.id === occ.id);
                        if (idx !== -1) {
                            playSearchPlaylistItem(idx);
                        }
                    });
                    
                    subCard.addEventListener("mouseenter", () => {
                        subCard.style.background = "rgba(255,255,255,0.04)";
                        const tempResult = {
                            payload: {
                                media_type: mediaType,
                                video_id: vidId,
                                start_time: occ.start_time,
                                end_time: occ.end_time,
                                filename: videoFilename
                            }
                        };
                        showSearchResultPreview(tempResult, subCard);
                    });
                    subCard.addEventListener("mouseleave", () => {
                        subCard.style.background = "rgba(255,255,255,0.01)";
                        hideSearchResultPreview();
                    });
                    
                    const viewOccBtn = subCard.querySelector(".view-occ-context-btn");
                    if (viewOccBtn) {
                        viewOccBtn.addEventListener("click", (e) => {
                            e.stopPropagation();
                            const idx = SEARCH_STATE.playlistItems.findIndex(item => item.id === occ.id);
                            if (idx !== -1) {
                                SEARCH_STATE.playlistIndex = idx;
                                updatePlaylistUI();
                            }
                            
                            const targetVid = STATE.allVideos.find(v => v.id === vidId);
                            if (targetVid) {
                                STATE.activeVideo = targetVid;
                                highlightAndScrollToDialogue(tempoDaFala(occ));
                            }
                        });
                    }
                    
                    listDiv.appendChild(subCard);
                });
                
                card.appendChild(occWrapper);
            }
        }
        
        // Hover previews para os cards principais
        card.addEventListener("mouseenter", () => {
            showSearchResultPreview(r, card);
        });
        card.addEventListener("mouseleave", () => {
            hideSearchResultPreview();
        });
        
        resultsList.appendChild(card);
    });
    
    // Atualizar UI dos controles de playlist
    const controlsDiv = searchContainer.querySelector(".search-playlist-controls");
    const optionsDiv = searchContainer.querySelector(".search-playlist-options");
    if (controlsDiv) {
        if (SEARCH_STATE.playlistItems.length > 0) {
            controlsDiv.style.display = "flex";
            if (optionsDiv) optionsDiv.style.display = "flex";
            updatePlaylistUI();
        } else {
            controlsDiv.style.display = "none";
            if (optionsDiv) optionsDiv.style.display = "none";
        }
    }
}

async function loadMoreResults() {
    SEARCH_STATE.isLoading = true;
    const searchRoot = getActiveElement("search-container") || document;
    const loader = searchRoot.querySelector(".search-loading-more");
    if (loader) loader.style.display = "block";
    
    SEARCH_STATE.offset += SEARCH_STATE.limit;
    
    try {
        const data = await CapIAuAPI.search(
            SEARCH_STATE.query,
            STATE.currentProjectId,
            SEARCH_STATE.activeMediaFilter,
            SEARCH_STATE.limit,
            SEARCH_STATE.offset
        );
        
        const results = data.results || [];
        if (results.length < SEARCH_STATE.limit) {
            SEARCH_STATE.hasMore = false;
        }
        
        SEARCH_STATE.loadedResults = SEARCH_STATE.loadedResults.concat(results);
        
        applyFiltersAndRenderCards();
        updateContextPills();
    } catch (err) {
        console.error("Erro ao carregar mais resultados:", err);
    } finally {
        SEARCH_STATE.isLoading = false;
        if (loader) loader.style.display = "none";
    }
}

function handleSearchInfiniteScroll(scrollEl) {
    if (!scrollEl) return;
    const searchContainer = getActiveElement("search-container");
    const isOut = !!searchContainer?.dataset?.dockOut;
    if (!isOut && STATE.currentRightTab !== "search") return;
    const threshold = 100; // pixels antes do final da rolagem
    if (scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight < threshold) {
        if (SEARCH_STATE.hasMore && !SEARCH_STATE.isLoading) {
            loadMoreResults();
        }
    }
}

/** O que cada resultado da Busca pode mostrar além do tempo e do texto. */
const BUSCA_EXIBIR = { porcentagem: "Porcentagem", falante: "Falante", titulo: "Título" };
const CHAVE_BUSCA_EXIBIR = "capiau_busca_esconder";

function lerBuscaEscondidos() {
    return (localStorage.getItem(CHAVE_BUSCA_EXIBIR) || "").split(",").filter(c => c in BUSCA_EXIBIR);
}

function aplicarBuscaExibir(searchContainer) {
    const escondidos = lerBuscaEscondidos();
    const lista = searchContainer.querySelector(".search-results-list");
    for (const chave of Object.keys(BUSCA_EXIBIR)) {
        const esconder = escondidos.includes(chave);
        lista?.classList.toggle(`sem-${chave}`, esconder);
        searchContainer.querySelector(`[data-exibir="${chave}"]`)?.setAttribute("aria-pressed", String(!esconder));
    }
}

function ligarBuscaExibir(searchContainer) {
    const olho = searchContainer.querySelector(".busca-exibir-toggle");
    const faixa = searchContainer.querySelector(".busca-exibir");
    olho.addEventListener("click", () => {
        faixa.hidden = !faixa.hidden;
        olho.setAttribute("aria-expanded", String(!faixa.hidden));
    });
    faixa.addEventListener("click", (e) => {
        const chave = e.target.closest("[data-exibir]")?.dataset.exibir;
        if (!chave) return;
        const escondidos = new Set(lerBuscaEscondidos());
        if (!escondidos.delete(chave)) escondidos.add(chave);
        localStorage.setItem(CHAVE_BUSCA_EXIBIR, [...escondidos].join(","));
        aplicarBuscaExibir(searchContainer);
    });
    aplicarBuscaExibir(searchContainer);
}

function renderSearchResults(query) {
    const searchContainer = getActiveElement("search-container");
    if (!searchContainer) return;

    searchContainer.innerHTML = `
        <div class="transcription-actions" style="border:none; padding: var(--sp-6) var(--sp-12); display: flex; align-items: center; justify-content: space-between; gap: var(--sp-8); flex-shrink: 0;">
            <h4 style="font-size:var(--fs-11); color:var(--accent); display: flex; align-items: center; gap: var(--sp-4); margin: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 140px;" data-tooltip="Resultados para: &quot;${escapeHtml(query)}&quot;">
                <i class="fa-solid ${SEARCH_STATE.exata ? "fa-quote-left" : "fa-wand-magic-sparkles"}"></i> ${SEARCH_STATE.exata ? escapeHtml(query) : `"${escapeHtml(query)}"`}
            </h4>
            <div class="search-type-tabs" style="margin: 0; padding: 0; border: none; gap: var(--sp-4); display: flex; align-items: center; flex-shrink: 0;">
                ${SEARCH_STATE.query ? `<button type="button" class="search-type-tab search-exata-toggle ${SEARCH_STATE.exata ? "active" : ""}" aria-pressed="${!!SEARCH_STATE.exata}" data-tooltip="${SEARCH_STATE.exata ? "Voltar à busca por significado" : "Palavras exatas: todas as falas em que isto foi dito"}" style="width: 24px; height: 24px; font-size: var(--fs-11); padding: 0;"><i class="fa-solid fa-quote-left"></i></button>` : ""}
                <div class="search-type-tab ${SEARCH_STATE.activeMediaFilter === '' ? 'active' : ''}" data-type="" data-tooltip="Todas as Mídias" style="width: 24px; height: 24px; font-size: var(--fs-11);"><i class="fa-solid fa-border-all"></i></div>
                <div class="search-type-tab ${SEARCH_STATE.activeMediaFilter === 'interview' ? 'active' : ''}" data-type="interview" data-tooltip="Entrevistas (ASR)" style="width: 24px; height: 24px; font-size: var(--fs-11);"><i class="fa-solid fa-microphone-lines"></i></div>
                <div class="search-type-tab ${SEARCH_STATE.activeMediaFilter === 'broll' ? 'active' : ''}" data-type="broll" data-tooltip="Bastidores (B-roll)" style="width: 24px; height: 24px; font-size: var(--fs-11);"><i class="fa-solid fa-video"></i></div>
                <div class="search-type-tab ${SEARCH_STATE.activeMediaFilter === 'photo' ? 'active' : ''}" data-type="photo" data-tooltip="Fotos de Set" style="width: 24px; height: 24px; font-size: var(--fs-11);"><i class="fa-solid fa-camera"></i></div>
                <div class="search-type-tab ${SEARCH_STATE.activeMediaFilter === 'person' ? 'active' : ''}" data-type="person" data-tooltip="Pessoas: onde ela aparece, fala ou é citada" style="width: 24px; height: 24px; font-size: var(--fs-11);"><i class="fa-solid fa-user"></i></div>
                <div class="search-type-tab ${SEARCH_STATE.activeMediaFilter === 'doc' ? 'active' : ''}" data-type="doc" data-tooltip="Documentos" style="width: 24px; height: 24px; font-size: var(--fs-11);"><i class="fa-solid fa-file-lines"></i></div>
            </div>
        </div>

        <div class="search-exata-resumo" style="padding: 0 var(--sp-12) var(--sp-6) var(--sp-12); font-size: var(--fs-10); font-weight: 600; color: var(--text-secondary); flex-shrink: 0;"${SEARCH_STATE.exata ? "" : " hidden"}></div>

        <div class="search-playlist-controls" style="display: none; align-items: center; justify-content: space-between; background: transparent; border: none; margin: 0 var(--sp-12) var(--sp-6) var(--sp-12); padding: 0; font-size: var(--fs-11); flex-shrink: 0; flex-wrap: wrap; gap: var(--sp-6);">
            <div style="display: flex; align-items: center; gap: var(--sp-4);">
                <button id="btn-search-prev" class="flat-sidebar-btn" style="padding: var(--sp-2) var(--sp-4); font-size: var(--fs-9); height: 20px; width: 20px; display: flex; align-items: center; justify-content: center;" data-tooltip="Resultado Anterior">
                    <i class="fa-solid fa-step-backward"></i>
                </button>
                <button id="btn-search-play-seq" class="flat-sidebar-btn" style="padding: var(--sp-2) var(--sp-6); font-size: var(--fs-10); height: 20px; display: flex; align-items: center; justify-content: center; gap: var(--sp-2); font-weight:600;" data-tooltip="Iniciar Reprodução Automática Sequencial">
                    <i class="fa-solid fa-play"></i> Autoplay
                </button>
                <button id="btn-search-next" class="flat-sidebar-btn" style="padding: var(--sp-2) var(--sp-4); font-size: var(--fs-9); height: 20px; width: 20px; display: flex; align-items: center; justify-content: center;" data-tooltip="Próximo Resultado">
                    <i class="fa-solid fa-step-forward"></i>
                </button>
            </div>
            <div style="display: flex; align-items: center; gap: var(--sp-8);">
                <div id="search-playlist-status" style="color: var(--text-muted); font-size: var(--fs-10); font-weight: 600;">
                    Nenhum selecionado
                </div>
                <div class="search-playlist-options" style="display: none; align-items: center; margin: 0; padding: 0;">
                    <label style="display: flex; align-items: center; gap: var(--sp-4); font-size: var(--fs-10); color: var(--text-secondary); cursor: pointer; user-select: none;" data-tooltip="Abrir fotos no player de vídeo">
                        <input type="checkbox" id="chk-search-photos-in-player" style="cursor: pointer; width: 11px; height: 11px; accent-color: var(--accent);">
                        <span>Abrir fotos</span>
                    </label>
                </div>
                <button type="button" class="busca-exibir-toggle" aria-expanded="false" aria-label="Escolher o que cada resultado mostra" data-tooltip="Escolher o que cada resultado mostra"><i class="fa-solid fa-sliders"></i></button>
            </div>
        </div>

        <div class="busca-exibir" role="group" aria-label="Mostrar em cada resultado" hidden>
            <span>Mostrar</span>
            ${Object.entries(BUSCA_EXIBIR).map(([chave, nome]) => `<button type="button" data-exibir="${chave}">${nome}</button>`).join("")}
        </div>

        <div class="context-filters-container">
            <!-- Pílulas contextuais e IA injetadas dinamicamente -->
        </div>

        <div class="search-results-list scrollable" style="flex: 1; overflow-y: auto; padding: 0 var(--sp-12) var(--sp-10) var(--sp-12); min-height: 0;"></div>
        
        <div class="search-loading-more" style="display:none; text-align:center; padding: var(--sp-10); font-size:var(--fs-11); color:var(--text-muted); flex-shrink: 0;">
            <i class="fa-solid fa-spinner fa-spin"></i> Carregando mais resultados...
        </div>
    `;

    ligarBuscaExibir(searchContainer);

    const btnPrev = searchContainer.querySelector("#btn-search-prev");
    const btnNext = searchContainer.querySelector("#btn-search-next");
    const btnPlaySeq = searchContainer.querySelector("#btn-search-play-seq");
    
    if (btnPrev) btnPrev.addEventListener("click", playPrevSearchItem);
    if (btnNext) btnNext.addEventListener("click", playNextSearchItem);
    if (btnPlaySeq) {
        btnPlaySeq.addEventListener("click", () => {
            SEARCH_STATE.autoplaySeq = !SEARCH_STATE.autoplaySeq;
            if (SEARCH_STATE.autoplaySeq) {
                const targetIdx = SEARCH_STATE.playlistIndex === -1 ? 0 : SEARCH_STATE.playlistIndex;
                playSearchPlaylistItem(targetIdx);
            } else {
                if (SEARCH_STATE.photoTimer) clearTimeout(SEARCH_STATE.photoTimer);
                const playerEl = document.getElementById("source-video");
                if (playerEl) playerEl.pause();
                updatePlaylistUI();
            }
        });
    }

    const chkSearch = searchContainer.querySelector("#chk-search-photos-in-player");
    if (chkSearch) {
        chkSearch.checked = STATE.openPhotosInPlayer;
        chkSearch.addEventListener("change", (e) => {
            STATE.openPhotosInPlayer = e.target.checked;
        });
    }

    searchContainer.querySelector(".search-exata-toggle")?.addEventListener("click", () => {
        runSemanticSearch({
            query: SEARCH_STATE.query,
            filter: SEARCH_STATE.activeMediaFilter,
            exata: !SEARCH_STATE.exata
        });
    });

    const tabs = searchContainer.querySelectorAll(".search-type-tab[data-type]");
    tabs.forEach(tab => {
        tab.addEventListener("click", async () => {
            tabs.forEach(t => t.classList.remove("active"));
            tab.classList.add("active");
            
            const selectedType = tab.getAttribute("data-type");
            if (selectedType === "person" && SEARCH_STATE.exata) {
                // "Pessoas" é outra busca: sai do modo exato e procura o nome, sem as aspas
                const nome = SEARCH_STATE.query.replace(/["“”«»]/g, " ").replace(/\s+/g, " ").trim();
                await runSemanticSearch({ query: nome, filter: "person", exata: false });
                return;
            }
            SEARCH_STATE.activeMediaFilter = selectedType;

            SEARCH_STATE.activeContextFilters.clear();
            SEARCH_STATE.activeAiCategory = null;
            SEARCH_STATE.showAllTags = false;

            // Resultado de busca em lote: a aba re-consulta a rota similar-batch
            // com o filtro de tipo (substitui o antigo dropdown de destino)
            if (SEARCH_STATE.similarBatchContext) {
                await runSimilarBatch(selectedType === "person" ? null : selectedType || null);
                return;
            }

            // Fazer uma nova busca no backend com o novo tipo de mídia selecionado
            SEARCH_STATE.offset = 0;
            SEARCH_STATE.hasMore = true;
            SEARCH_STATE.loadedResults = [];
            
            const resultsList = searchContainer.querySelector(".search-results-list");
            if (resultsList) {
                resultsList.innerHTML = "<div class='loading' style='padding: var(--sp-14);'>Filtrando mídias...</div>";
            }
            
            try {
                const data = await fetchSearchFirstPage();
                SEARCH_STATE.loadedResults = data.results || [];
                updateContextPills();
                applyFiltersAndRenderCards();
            } catch (err) {
                console.error("Erro ao filtrar busca:", err);
                if (resultsList) {
                    resultsList.innerHTML = `<div class='error' style='padding: var(--sp-14);'>Erro: ${err.message}</div>`;
                }
            }
        });
    });

    updateContextPills();
    applyFiltersAndRenderCards();

    const resultsListEl = searchContainer.querySelector(".search-results-list");
    if (resultsListEl) {
        resultsListEl.addEventListener("scroll", () => handleSearchInfiniteScroll(resultsListEl));
    }
}

/**
 * Roda a busca do cabeçalho. Consulta só com frases entre aspas vai para a busca exata.
 * @param {{query?: string, filter?: string, exata?: boolean}} [opts] - repete uma busca trocando o modo
 */
async function runSemanticSearch(opts = {}) {
    const searchInput = document.getElementById("semantic-search-input");
    const filterSelect = document.getElementById("search-filter");
    if (!searchInput) return;

    const query = opts.query ?? searchInput.value.trim();
    if (!query) return;
    
    const exata = opts.exata ?? pedeBuscaExata(query);
    let filter = opts.filter ?? (filterSelect ? filterSelect.value : "");
    if (exata && filter === "person") filter = ""; // palavras exatas filtram por mídia, não por pessoa
    const searchContainer = getActiveElement("search-container");
    if (searchContainer) {
        searchContainer.innerHTML = "<div class='loading' style='padding: var(--sp-14);'>" + (exata ? "Procurando as palavras nas falas..." : "Buscando conceitos na biblioteca...") + "</div>";
    }
    
    STATE.currentRightTab = "search";
    if (window.expandRightPanel) window.expandRightPanel();

    SEARCH_STATE.query = query;
    SEARCH_STATE.exata = exata ? {} : null;
    SEARCH_STATE.playlistIndex = -1; // lista nova: "próximo" começa do primeiro
    SEARCH_STATE.similarBatchContext = null; // sai do modo lote: abas voltam à busca normal
    SEARCH_STATE.offset = 0;
    SEARCH_STATE.hasMore = true;
    SEARCH_STATE.isLoading = false;
    SEARCH_STATE.loadedResults = [];
    SEARCH_STATE.activeMediaFilter = filter;
    SEARCH_STATE.activeContextFilters.clear();
    SEARCH_STATE.aiCategories = null;
    SEARCH_STATE.activeAiCategory = null;
    SEARCH_STATE.showAllTags = false;

    try {
        const data = await fetchSearchFirstPage();
        SEARCH_STATE.loadedResults = data.results || [];
        SEARCH_STATE.indexStatus = data.index_status || "ok";
        SEARCH_STATE.indexWarning = data.warning || null;
        
        renderSearchResults(query);
    } catch (err) {
        console.error("Erro na busca:", err);
        SEARCH_STATE.indexStatus = "unavailable";
        SEARCH_STATE.indexWarning = err.message;
        if (searchContainer) {
            searchContainer.innerHTML = `<div class='error' style='padding: var(--sp-14);'>Erro na busca: ${escapeHtml(err.message)}</div>`;
        }
    }
}
window.runSemanticSearch = runSemanticSearch;

/**
 * Busca visual "Encontrar similares" (E2.B6): mostra no painel de busca as mídias
 * visualmente próximas de uma foto ou de um momento de vídeo, via CLIP local.
 * @param {"photo"|"video"} kind
 * @param {number} id - photo_id ou video_id
 * @param {{timestamp?: number, label?: string}} opts
 */
async function showSimilarMedia(kind, id, opts = {}) {
    const searchContainer = getActiveElement("search-container");
    if (searchContainer) {
        searchContainer.innerHTML = "<div class='loading' style='padding: var(--sp-14);'>Buscando mídias visualmente similares (CLIP local)...</div>";
    }
    STATE.currentRightTab = "search";
    if (window.expandRightPanel) window.expandRightPanel();

    SEARCH_STATE.query = "";
    SEARCH_STATE.exata = null;
    SEARCH_STATE.similarBatchContext = null; // sai do modo lote: abas voltam à busca normal
    SEARCH_STATE.offset = 0;
    SEARCH_STATE.hasMore = false; // resultado fechado: sem paginação/infinite scroll
    SEARCH_STATE.isLoading = false;
    SEARCH_STATE.loadedResults = [];
    SEARCH_STATE.indexStatus = "ok";
    SEARCH_STATE.indexWarning = null;
    SEARCH_STATE.activeMediaFilter = "";
    SEARCH_STATE.activeContextFilters.clear();
    SEARCH_STATE.aiCategories = null;
    SEARCH_STATE.activeAiCategory = null;
    SEARCH_STATE.showAllTags = false;

    try {
        const params = new URLSearchParams({ project_id: STATE.currentProjectId });
        if (kind === "video" && opts.timestamp != null) params.set("timestamp", opts.timestamp.toFixed(2));
        const data = await CapIAuAPI.request(`/api/media/${kind}/${id}/similar?${params}`);
        SEARCH_STATE.loadedResults = data.results || [];
        SEARCH_STATE.indexStatus = data.index_status || "ok";
        SEARCH_STATE.indexWarning = data.warning || null;
        renderSearchResults(opts.label ? `Similares a: ${opts.label}` : "Similares (visual)");
    } catch (err) {
        console.error("Erro na busca de similares:", err);
        SEARCH_STATE.indexStatus = "unavailable";
        SEARCH_STATE.indexWarning = err.message;
        if (searchContainer) {
            searchContainer.innerHTML = `<div class='error' style='padding: var(--sp-14);'>Erro ao buscar similares: ${err.message}</div>`;
        }
    }
}
window.showSimilarMedia = showSimilarMedia;

window.selectedSimilarItems = [];

window.toggleSelectSimilarItem = function(kind, id, title, cardEl, timestamp = null, mediaType = null) {
    if (!window.selectedSimilarItems) {
        window.selectedSimilarItems = [];
    }
    const idx = window.selectedSimilarItems.findIndex(item =>
        item.kind === kind &&
        item.id === id &&
        (kind !== "video" || item.timestamp === timestamp)
    );

    if (idx >= 0) {
        window.selectedSimilarItems.splice(idx, 1);
        cardEl.classList.remove("selected-for-similar");
        const icon = cardEl.querySelector(".btn-select-similar-item i");
        if (icon) {
            icon.className = "fa-regular fa-square";
            icon.style.color = "var(--text-muted)";
        }
    } else {
        window.selectedSimilarItems.push({ kind, id, title, timestamp, mediaType });
        cardEl.classList.add("selected-for-similar");
        const icon = cardEl.querySelector(".btn-select-similar-item i");
        if (icon) {
            icon.className = "fa-solid fa-square-check";
            icon.style.color = "var(--accent)";
        }
    }
    
    window.updateSimilarSelectionUI();
};

window.updateSimilarSelectionUI = function() {
    const count = window.selectedSimilarItems ? window.selectedSimilarItems.length : 0;
    
    const searchBtn = document.getElementById("btn-search-similar-selected");
    const clearBtn = document.getElementById("btn-clear-similar-selected");
    const countSpan = document.getElementById("similar-selected-count");
    
    if (searchBtn) {
        searchBtn.style.display = count > 0 ? "inline-flex" : "none";
    }
    if (clearBtn) {
        clearBtn.style.display = count > 0 ? "inline-flex" : "none";
    }
    if (countSpan) {
        countSpan.textContent = count;
    }
    
    document.querySelectorAll(".media-card, .photo-card, .search-result-card").forEach(el => {
        const vidId = el.getAttribute("data-video-id");
        const photoId = el.getAttribute("data-photo-id");
        
        let isSelected = false;
        if (vidId) {
            isSelected = window.selectedSimilarItems && window.selectedSimilarItems.some(item => item.kind === "video" && item.id == vidId && item.timestamp === null);
        } else if (photoId) {
            isSelected = window.selectedSimilarItems && window.selectedSimilarItems.some(item => item.kind === "photo" && item.id == photoId);
        }
        
        const selectBtn = el.querySelector(".btn-select-similar-item");
        const icon = selectBtn ? selectBtn.querySelector("i") : null;
        
        const isSearchResult = el.classList.contains("search-result-card");
        if (isSearchResult) {
            const isVideo = el.classList.contains("type-interview") || el.classList.contains("type-broll");
            if (isVideo) {
                const foundItem = SEARCH_STATE.playlistItems.find(item => item.cardElement === el);
                if (foundItem) {
                    isSelected = window.selectedSimilarItems && window.selectedSimilarItems.some(item => 
                        item.kind === "video" && item.id == foundItem.video_id && item.timestamp === foundItem.start_time
                    );
                }
            } else {
                const foundItem = SEARCH_STATE.playlistItems.find(item => item.cardElement === el);
                if (foundItem) {
                    isSelected = window.selectedSimilarItems && window.selectedSimilarItems.some(item => 
                        item.kind === "photo" && item.id == foundItem.photo_id
                    );
                }
            }
        }
        
        if (isSelected) {
            el.classList.add("selected-for-similar");
            if (icon) {
                icon.className = "fa-solid fa-square-check";
                icon.style.color = "var(--accent)";
            }
        } else {
            el.classList.remove("selected-for-similar");
            if (icon) {
                icon.className = "fa-regular fa-square";
                icon.style.color = "var(--text-muted)";
            }
        }
    });
};

window.clearSimilarSelection = function() {
    window.selectedSimilarItems = [];
    document.querySelectorAll(".selected-for-similar").forEach(el => {
        el.classList.remove("selected-for-similar");
        const icon = el.querySelector(".btn-select-similar-item i");
        if (icon) {
            icon.className = "fa-regular fa-square";
            icon.style.color = "var(--text-muted)";
        }
    });
    window.updateSimilarSelectionUI();
};

function escapeHtml(str) {
    const div = document.createElement("div");
    div.textContent = String(str ?? "");
    return div.innerHTML.replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
window.escapeHtml = escapeHtml;

/** Traduz os códigos de warning do backend para frases didáticas. */
function describeSimilarWarnings(warnings = []) {
    const out = [];
    let semIndice = 0;
    warnings.forEach(w => {
        if (w === "photos_use_descriptions") {
            out.push("fotos não têm fala — usando as descrições geradas pela análise");
        } else if (String(w).startsWith("item_sem_indice:")) {
            semIndice++;
        }
    });
    if (semIndice > 0) {
        out.push(semIndice === 1
            ? "1 item foi ignorado (ainda não analisado/indexado)"
            : `${semIndice} itens foram ignorados (ainda não analisados/indexados)`);
    }
    return out;
}

/** Cabeçalho-receita: mostra COMO a busca em lote foi montada (didática). */
function injectSimilarRecipeHeader(data) {
    const ctx = SEARCH_STATE.similarBatchContext;
    const searchContainer = getActiveElement("search-container");
    if (!ctx || !searchContainer) return;

    const n = ctx.items.length;
    const cohesionPct = Math.round((data.cohesion || 0) * 100);
    const modeLine = data.mode_used === "uniao"
        ? `<i class="fa-solid fa-arrows-split-up-and-left"></i> Seleção variada (coesão ${cohesionPct}%) — buscando parecidos com <strong>qualquer um</strong> dos ${n} itens`
        : `<i class="fa-solid fa-arrows-to-circle"></i> Buscando o <strong>tema comum</strong> entre ${n === 1 ? "o item selecionado" : `os ${n} itens`} (coesão da seleção: ${cohesionPct}%)`;
    const criteriaLine = ctx.searchType === "visual"
        ? "Critério: aparência visual (CLIP) — cores, enquadramento e composição"
        : "Critério: assunto e contexto (embeddings de texto) — o que é falado ou descrito";
    const sourcesLine = ctx.titles.map(t => escapeHtml(t)).join(", ");
    const warningsHtml = describeSimilarWarnings(data.warnings)
        .map(w => `<div class="similar-recipe-warning"><i class="fa-solid fa-triangle-exclamation"></i> ${escapeHtml(w)}</div>`)
        .join("");

    const header = document.createElement("div");
    header.className = "similar-recipe-header";
    header.innerHTML = `
        <div class="recipe-mode">${modeLine}</div>
        <div class="recipe-sources">${escapeHtml(criteriaLine)}</div>
        <div class="recipe-sources">Itens de origem: ${sourcesLine}</div>
        ${warningsHtml}
    `;
    const titleDiv = searchContainer.querySelector(".transcription-actions");
    if (titleDiv) titleDiv.insertAdjacentElement("afterend", header);
    else searchContainer.prepend(header);
}

/** Executa/re-executa a busca em lote (as abas de tipo re-consultam com filtro). */
async function runSimilarBatch(mediaTypeFilter = null) {
    const ctx = SEARCH_STATE.similarBatchContext;
    if (!ctx) return;

    const searchContainer = getActiveElement("search-container");
    if (searchContainer) {
        const loadingMsg = ctx.searchType === "visual"
            ? "Buscando mídias com aparência parecida (CLIP local)..."
            : "Buscando mídias sobre o mesmo assunto (busca semântica local)...";
        searchContainer.innerHTML = `<div class='loading' style='padding: var(--sp-14);'>${loadingMsg}</div>`;
    }

    SEARCH_STATE.query = "";
    SEARCH_STATE.exata = null;
    SEARCH_STATE.offset = 0;
    SEARCH_STATE.hasMore = false;
    SEARCH_STATE.isLoading = false;
    SEARCH_STATE.loadedResults = [];
    SEARCH_STATE.activeMediaFilter = mediaTypeFilter || "";
    SEARCH_STATE.activeContextFilters.clear();
    SEARCH_STATE.aiCategories = null;
    SEARCH_STATE.activeAiCategory = null;
    SEARCH_STATE.showAllTags = false;

    try {
        const data = await CapIAuAPI.request("/api/media/similar-batch", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                project_id: STATE.currentProjectId,
                items: ctx.items,
                search_type: ctx.searchType,
                media_type_filter: mediaTypeFilter || "all",
                limit: 20
            })
        });

        SEARCH_STATE.loadedResults = data.results || [];
        SEARCH_STATE.indexStatus = data.index_status || "ok";
        SEARCH_STATE.indexWarning = data.warning || null;
        const criteriaName = ctx.searchType === "visual" ? "aparência visual" : "assunto em comum";
        renderSearchResults(`Similares (${criteriaName}) a ${ctx.items.length} ${ctx.items.length === 1 ? "item" : "itens"}`);
        injectSimilarRecipeHeader(data);
    } catch (err) {
        console.error("Erro na busca de similares em lote:", err);
        SEARCH_STATE.indexStatus = "unavailable";
        SEARCH_STATE.indexWarning = err.message;
        if (searchContainer) {
            searchContainer.innerHTML = `<div class='error' style='padding: var(--sp-14);'>Erro ao buscar similares: ${escapeHtml(err.message)}</div>`;
        }
    }
}

async function checkSystemHealth() {
    try {
        const health = await CapIAuAPI.fetchHealth();
        const dot = document.getElementById("health-dot");
        const label = document.getElementById("health-label");
        const badge = document.getElementById("health-status-badge");
        if (dot && label && badge) {
            label.textContent = `:${health.port || 8000}`;
            if (health.status === "ok") {
                dot.style.background = "#22c55e";
                dot.style.boxShadow = "0 0 6px #22c55e";
                badge.setAttribute("data-tooltip", `Servidor Ativo na Porta ${health.port} | Banco: OK | Qdrant: OK`);
            } else {
                dot.style.background = "#f43f5e";
                dot.style.boxShadow = "0 0 6px #f43f5e";
                const errDetail = health.qdrant_error ? ` (${health.qdrant_error})` : "";
                badge.setAttribute("data-tooltip", `⚠️ Servidor Degradado (Porta ${health.port}) | Qdrant: Indisponível${errDetail}`);
            }
        }
    } catch (err) {
        const dot = document.getElementById("health-dot");
        const badge = document.getElementById("health-status-badge");
        if (dot && badge) {
            dot.style.background = "#f43f5e";
            badge.setAttribute("data-tooltip", "⚠️ Servidor Desconectado / Inacessível");
        }
    }
}
window.checkSystemHealth = checkSystemHealth;

/** Pré-sugere o critério conforme a seleção (só fotos -> visual; só entrevistas -> textual). */
function applySimilarCriteriaSuggestion() {
    const sel = window.selectedSimilarItems || [];
    const hint = document.getElementById("similar-criteria-hint");
    const types = sel.map(i => i.kind === "photo" ? "photo" : (i.mediaType || "video"));

    let suggested = null;
    if (sel.length > 0 && types.every(t => t === "photo")) suggested = "visual";
    else if (sel.length > 0 && types.every(t => t === "interview")) suggested = "textual";

    const target = suggested || localStorage.getItem("similar_search_type_last") || "visual";
    const radio = document.querySelector(`input[name='similar-search-type'][value='${target}']`);
    if (radio) radio.checked = true;

    if (hint) {
        if (suggested === "visual") {
            hint.style.display = "block";
            hint.textContent = "Sugerido para sua seleção (só fotos): comparar a aparência costuma funcionar melhor.";
        } else if (suggested === "textual") {
            hint.style.display = "block";
            hint.textContent = "Sugerido para sua seleção (só entrevistas): comparar o assunto das falas costuma funcionar melhor.";
        } else {
            hint.style.display = "none";
        }
    }
}

window.searchSimilarMultiple = async function() {
    if (!window.selectedSimilarItems || window.selectedSimilarItems.length === 0) return;

    const checkedRadio = document.querySelector("input[name='similar-search-type']:checked");
    const searchType = checkedRadio ? checkedRadio.value : "visual";
    localStorage.setItem("similar_search_type_last", searchType);

    SEARCH_STATE.similarBatchContext = {
        items: window.selectedSimilarItems.map(item => ({
            kind: item.kind, id: item.id, timestamp: item.timestamp
        })),
        titles: window.selectedSimilarItems.map(item => item.title || `${item.kind} ${item.id}`),
        searchType
    };

    STATE.currentRightTab = "search";
    const searchTabBtn = document.querySelector(`.tab-btn[data-tab="tab-search"]`);
    if (searchTabBtn) searchTabBtn.click();

    const similarDropdown = document.getElementById("library-similar-settings-dropdown");
    if (similarDropdown) similarDropdown.style.display = "none";

    await runSimilarBatch(null);
};

// Inicialização da Aplicação
window.addEventListener("DOMContentLoaded", () => {
    console.log("CapIAu-Talho: Inicializando os módulos...");

    // Fontes enviadas para o projeto (títulos): guardadas no servidor, registradas aqui
    carregarFontesDoProjeto();
    STATE.on("projectChanged", (projectId) => carregarFontesDoProjeto(projectId));

    // Checagem inicial de saúde do servidor (porta e Qdrant)
    checkSystemHealth();
    setInterval(checkSystemHealth, 30000);

    const healthBadge = document.getElementById("health-status-badge");
    if (healthBadge) {
        healthBadge.addEventListener("click", () => checkSystemHealth());
    }

    // Event listeners para busca de similares em lote
    const searchSimilarBtn = document.getElementById("btn-search-similar-selected");
    const clearSimilarBtn = document.getElementById("btn-clear-similar-selected");
    const triggerSimilarBtn = document.getElementById("btn-trigger-similar-search");
    const similarDropdown = document.getElementById("library-similar-settings-dropdown");
    
    if (searchSimilarBtn) {
        searchSimilarBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            if (similarDropdown) {
                if (similarDropdown.style.display === "none") {
                    applySimilarCriteriaSuggestion();
                    similarDropdown.style.display = "flex";
                } else {
                    similarDropdown.style.display = "none";
                }
            }
        });
    }
    
    if (clearSimilarBtn) {
        clearSimilarBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            window.clearSimilarSelection();
        });
    }
    
    if (triggerSimilarBtn) {
        triggerSimilarBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            window.searchSimilarMultiple();
        });
    }
    
    // Close similar settings popover when clicking outside
    document.addEventListener("click", (e) => {
        if (similarDropdown && similarDropdown.style.display === "flex") {
            if (!similarDropdown.contains(e.target) && e.target !== searchSimilarBtn && !searchSimilarBtn.contains(e.target)) {
                similarDropdown.style.display = "none";
            }
        }
    });

    // Inicializa a customização de abas (Drag & Drop e Visibilidade)
    initTabsCustomization();
    initHeaderMenus();
    window.initTabsCustomization = initTabsCustomization;

    // Motor Global de Tooltips Premium NLE
    function initGlobalTooltips(doc = document, win = window) {
        if (!doc || !doc.body) return;
        if (doc._hasGlobalTooltipsInitialized) return;
        doc._hasGlobalTooltipsInitialized = true;

        // Auto-converter de title para data-tooltip para tooltips premium unificadas
        const convertTitleToTooltip = (root = doc) => {
            if (!root) return;
            if (root.nodeType === Node.ELEMENT_NODE && root.hasAttribute("title")) {
                const title = root.getAttribute("title");
                if (title && !root.hasAttribute("data-tooltip")) {
                    root.setAttribute("data-tooltip", title);
                }
                root.removeAttribute("title");
            }
            if (root.querySelectorAll) {
                root.querySelectorAll("[title]").forEach(el => {
                    const title = el.getAttribute("title");
                    if (title && !el.hasAttribute("data-tooltip")) {
                        el.setAttribute("data-tooltip", title);
                    }
                    el.removeAttribute("title");
                });
            }
        };
        convertTitleToTooltip(doc);
        
        // Configura um MutationObserver para lidar com elementos criados dinamicamente e atributos title injetados
        const observer = new MutationObserver((mutations) => {
            mutations.forEach(mutation => {
                if (mutation.type === "attributes" && mutation.attributeName === "title") {
                    const el = mutation.target;
                    if (el && el.hasAttribute && el.hasAttribute("title")) {
                        const title = el.getAttribute("title");
                        if (title && !el.hasAttribute("data-tooltip")) {
                            el.setAttribute("data-tooltip", title);
                        }
                        el.removeAttribute("title");
                    }
                    return;
                }
                mutation.addedNodes.forEach(node => {
                    if (node.nodeType === Node.ELEMENT_NODE) {
                        convertTitleToTooltip(node);
                    }
                });
            });
        });
        observer.observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["title"] });

        // Criar elemento global de tooltip
        let globalTooltip = doc.getElementById("global-tooltip");
        if (!globalTooltip) {
            globalTooltip = doc.createElement("div");
            globalTooltip.id = "global-tooltip";
            doc.body.appendChild(globalTooltip);
        }
        globalTooltip.style.display = "";

        // Eventos mouseover/mouseout delegados para exibir e posicionar a tooltip global
        doc.body.addEventListener("mouseover", (e) => {
            // Suprime preventivamente qualquer atributo title no elemento sob o cursor ou seus ancestrais
            const titledEl = e.target.closest("[title]");
            if (titledEl && titledEl.hasAttribute && titledEl.hasAttribute("title")) {
                const title = titledEl.getAttribute("title");
                if (title && !titledEl.hasAttribute("data-tooltip")) {
                    titledEl.setAttribute("data-tooltip", title);
                }
                titledEl.removeAttribute("title");
            }

            const target = e.target.closest("[data-tooltip]");
            if (!target) return;
            globalTooltip.style.display = "";

            // Sliders de controle na sidebar esquerda só exibem tooltip no estado mínimo (.sidebar-minimal), pois nos outros estados os valores/rótulos já aparecem na tela
            const sidebarLeft = target.closest("#sidebar-left");
            if (sidebarLeft && (target.matches(".adjustments-row input[type='range']") || target.matches("#library-zoom-slider"))) {
                if (!sidebarLeft.classList.contains("sidebar-minimal")) {
                    return;
                }
            }

            // Abas da biblioteca/sidebar (.tab-btn): exibem tooltip apenas nos estágios compacto e mínimo (onde mostram apenas ícones de linha). No estágio normal (texto visível), a tooltip é dispensada.
            if (target.matches(".tab-btn, .media-tabs .tab-btn")) {
                const sidebar = target.closest("#sidebar-left, #sidebar-right, .sidebar-left, .sidebar-right");
                if (sidebar && sidebar.classList.contains("sidebar-normal")) {
                    return;
                }
            }

            const text = target.getAttribute("data-tooltip");
            if (!text) return;

            // Identifica se o elemento hovered é o título/descrição de um card de mídia na biblioteca (fotos/vídeos)
            const isMediaTitle = !!target.closest(".media-card .media-info h4, .media-card h4, .media-info h4, .tree-file-item h4") && !target.closest("button");

            if (text.includes("\n")) {
                const parts = text.split("\n");
                const titlePart = escapeHtml(parts[0].trim());
                const descLines = parts.slice(1).filter((line, idx) => idx > 0 || line.trim() !== "");
                const descPart = escapeHtml(descLines.join("\n").trim());
                
                if (descPart && titlePart && descPart !== titlePart && !descPart.startsWith(titlePart)) {
                    globalTooltip.innerHTML = `<div style="font-weight: 600; color: #ffffff; margin-bottom: var(--sp-2); word-break: break-word;">${titlePart}</div><div style="font-weight: 400; opacity: 0.90; white-space: pre-line; word-break: break-word;">${descPart}</div>`;
                } else {
                    const singleText = descPart || titlePart;
                    globalTooltip.innerHTML = `<div style="font-weight: 400; opacity: 0.95; white-space: pre-line; word-break: break-word;">${singleText}</div>`;
                }
            } else {
                globalTooltip.innerHTML = `<div style="font-weight: 400; opacity: 0.95; white-space: pre-line; word-break: break-word;">${escapeHtml(text.trim())}</div>`;
            }

            if (isMediaTitle) {
                globalTooltip.classList.add("media-desc-tooltip");
                const card = target.closest(".media-card, .tree-file-item");
                const cardRect = card ? card.getBoundingClientRect() : null;
                const isGrid = !!target.closest(".view-mode-grid");

                if (isGrid && cardRect) {
                    globalTooltip.style.width = `${cardRect.width}px`;
                    globalTooltip.style.maxWidth = `${Math.max(cardRect.width, 280)}px`;
                } else {
                    globalTooltip.style.width = "max-content";
                    globalTooltip.style.maxWidth = "320px";
                }
            } else {
                globalTooltip.classList.remove("media-desc-tooltip");
                globalTooltip.style.width = "";
                globalTooltip.style.maxWidth = "";
            }

            globalTooltip.classList.add("visible");

            // Calcula a posição da tooltip
            const rect = target.getBoundingClientRect();
            const tooltipRect = globalTooltip.getBoundingClientRect();

            let top = 0;
            let left = 0;

            if (isMediaTitle) {
                const h4El = target.closest("h4") || target;
                const h4Rect = h4El.getBoundingClientRect();
                const card = target.closest(".media-card, .tree-file-item");
                const cardRect = card ? card.getBoundingClientRect() : null;
                const isGrid = !!target.closest(".view-mode-grid");

                if (isGrid) {
                    // Abre exatamente no começo da parte do texto (abaixo da thumbnail da foto/vídeo, sem tampar a foto)
                    top = h4Rect.top - 2;
                    left = cardRect ? cardRect.left : h4Rect.left;
                } else {
                    // Modo lista: abre no início do texto à direita da thumbnail
                    top = h4Rect.top - 3;
                    left = h4Rect.left - 4;
                }

                // Evita que ultrapasse a borda inferior da tela
                if (top + tooltipRect.height > win.innerHeight - 8) {
                    const overflowBottom = (top + tooltipRect.height) - (win.innerHeight - 8);
                    top = Math.max(8, top - overflowBottom);
                }
            } else {
                const sidebarToolbar = target.closest("#timeline-actions-sidebar");
                const isRestoreLine = target.matches("#reopen-toolbar, #reopen-headers, .timeline-header-restore-line, .restore-line");

                if (sidebarToolbar && !sidebarToolbar.classList.contains("horizontal-toolbar")) {
                    // Barra de ferramentas na posição lateral clássica (1 ou 2 colunas):
                    // Posiciona à DIREITA de toda a barra para NUNCA tampar os botões da barra ou da coluna adjacente
                    const sidebarRect = sidebarToolbar.getBoundingClientRect();
                    left = sidebarRect.right + 10;
                    top = rect.top + (rect.height - tooltipRect.height) / 2;
                    // Clamp vertical para não vazar o topo ou rodapé da tela
                    top = Math.max(8, Math.min(win.innerHeight - tooltipRect.height - 8, top));
                } else if (isRestoreLine) {
                    // Linhas restauradoras finas na borda da tela
                    left = rect.right + 10;
                    top = rect.top + (rect.height - tooltipRect.height) / 2;
                    top = Math.max(8, Math.min(win.innerHeight - tooltipRect.height - 8, top));
                } else if (sidebarToolbar && sidebarToolbar.classList.contains("horizontal-toolbar")) {
                    // Barra de ferramentas em modo horizontal (acima da timeline):
                    // Prioridade: ACIMA do botão (para não sobrepor a régua de tempo, agulha e clipes da timeline)
                    top = rect.top - tooltipRect.height - 8;
                    left = rect.left + (rect.width - tooltipRect.width) / 2;

                    // Se não houver espaço acima (topo da viewport), abre abaixo
                    if (top < 8) {
                        top = rect.bottom + 8;
                    }
                } else {
                    // Posição padrão para demais botões e controles: acima do elemento
                    top = rect.top - tooltipRect.height - 8;
                    left = rect.left + (rect.width - tooltipRect.width) / 2;

                    // Se sair do topo da tela, coloca abaixo do elemento
                    if (top < 8) {
                        top = rect.bottom + 8;
                    }
                }
            }

            // Garante que não ultrapasse as bordas laterais da tela
            const screenMargin = 8;
            if (left < screenMargin) {
                left = screenMargin;
            } else if (left + tooltipRect.width > win.innerWidth - screenMargin) {
                left = win.innerWidth - tooltipRect.width - screenMargin;
            }

            globalTooltip.style.top = `${top}px`;
            globalTooltip.style.left = `${left}px`;
        });

        // Atualização em tempo real da tooltip global durante arrastes de sliders (evento input)
        doc.body.addEventListener("input", (e) => {
            const target = e.target.closest("[data-tooltip]");
            if (!target) return;
            if (globalTooltip && globalTooltip.classList.contains("visible")) {
                const text = target.getAttribute("data-tooltip");
                if (text) {
                    globalTooltip.innerHTML = `<div style="font-weight: 400; opacity: 0.95; white-space: pre-line; word-break: break-word;">${escapeHtml(text.trim())}</div>`;
                    const rect = target.getBoundingClientRect();
                    const tooltipRect = globalTooltip.getBoundingClientRect();
                    let left = rect.left + (rect.width - tooltipRect.width) / 2;
                    const screenMargin = 8;
                    if (left < screenMargin) {
                        left = screenMargin;
                    } else if (left + tooltipRect.width > win.innerWidth - screenMargin) {
                        left = win.innerWidth - tooltipRect.width - screenMargin;
                    }
                    globalTooltip.style.left = `${left}px`;
                }
            }
        });

        doc.body.addEventListener("mouseout", (e) => {
            const target = e.target.closest("[data-tooltip]");
            if (!target) return;
            globalTooltip.classList.remove("visible");
            globalTooltip.classList.remove("media-desc-tooltip");
            globalTooltip.style.width = "";
            globalTooltip.style.maxWidth = "";
        });

        // Desaparece com a tooltip global imediatamente ao clicar
        doc.body.addEventListener("pointerdown", () => {
            if (globalTooltip && globalTooltip.classList.contains("visible")) {
                globalTooltip.classList.remove("visible");
                globalTooltip.classList.remove("media-desc-tooltip");
                globalTooltip.style.width = "";
                globalTooltip.style.maxWidth = "";
            }
        }, true);

        window.hideGlobalTooltip = () => {
            if (globalTooltip) {
                globalTooltip.classList.remove("visible");
                globalTooltip.classList.remove("media-desc-tooltip");
                globalTooltip.style.width = "";
                globalTooltip.style.maxWidth = "";
            }
        };
    }
    window.initGlobalTooltips = initGlobalTooltips;

    // Inicializa tooltips no documento principal
    initGlobalTooltips(document, window);

    // Instanciando os gerenciadores
    const workspace = new WorkspaceManager();
    window.workspaceManager = workspace;
    window.dockDrag = new DockDragController(workspace);
    // Abas do Painel Lateral destacáveis (F5a); antes da restauração, que pode reabrir abas destacadas.
    window.tabPanels = new TabPanels(workspace, window.dockDrag);
    window.tabPanelTabFromValue = tabFromButtonValue;
    // P14: abas que estavam no outro menu voltam para lá (depois dos cliques nativos das faixas).
    setTimeout(() => window.tabPanels.mountSavedStrips(), 0);
    // Janelas destacadas da sessão anterior: reabre sozinho ou mostra "Restaurar janelas".
    window.popoutRestorer = new PopoutRestorer(workspace, window.dockDrag);
    setTimeout(() => window.popoutRestorer.start(), 1200);
    const player = new VideoPlayer();
    window.player = player;
    const library = new LibraryManager();
    window.libraryManager = library;
    const panels = new PanelsManager();
    window.panelsManager = panels;
    const chat = new ChatManager();
    const projects = new ProjectsManager();
    const welcomeHub = new WelcomeHub();
    window.welcomeHub = welcomeHub;
    window.FaceManager = FaceManager;
    FaceManager.init();
    window.EntityManager = EntityManager;
    EntityManager.init();
    window.TEXT_AI_ENGINE = TEXT_AI_ENGINE;
    TEXT_AI_ENGINE.init();
    window.TITLES_TAB = TITLES_TAB;
    TITLES_TAB.init();
    window.LEGENDAS_UI = LEGENDAS_UI;
    LEGENDAS_UI.init();
    initSequenceIndex();
    instalarTrechoNaMao();
    initDocReader();
    window.openDocumentInReader = (docId, opts) => DOC_READER.openDocument(docId, opts);
    initWebMCP();

    const btnToolAddText = document.getElementById("btn-tool-add-text");
    if (btnToolAddText) {
        btnToolAddText.addEventListener("click", () => {
            TEXT_AI_ENGINE.insertSuggestion({
                presetId: "gc_cinema_classic",
                title: "Novo Título",
                subtitle: "Subtexto / Cargo",
                startFrame: window.TIMELINE_STATE?.playheadFrame || 0
            });
        });
    }

    const settingsPanel = new SettingsPanelManager();
    window.settingsPanel = settingsPanel;
    const themeManager = new ThemeManager({ STATE, CapIAuAPI });
    window.themeManager = themeManager;
    themeManager.load();

    // Aparência ao vivo: janela flutuante (cor de interação, fundo, trilhas, fonte, tamanho, peso).
    const appearanceWindow = new AppearanceWindow({ themeManager, STATE });
    window.appearanceWindow = appearanceWindow;
    document.getElementById("btn-open-appearance")?.addEventListener("click", () => appearanceWindow.toggle());
    
    // Inicializa o sistema de auto-salvamento local e a barra de abas de sequências (Task 25 / 2D)
    initAutosave();
    const sequenceTabs = initSequenceTabs();

    // Painel de Exportação de Vídeo: auto-ligado ao #btn-export-video (js/exportVideo.js)
    initExportVideoPanel();
    initLotesPainel();
    initElencoPainel();
    CREDITS_NORMALIZER.init(); // ficha técnica e correção dos GCs leem o mesmo cadastro

    // Botão de Render Cache: In para Out (ou sequência inteira)
    const btnRenderCache = document.getElementById("btn-render-cache-timeline");
    if (btnRenderCache) {
        btnRenderCache.addEventListener("click", () => {
            RENDER_CACHE_MANAGER.renderInOut();
        });
    }

    // -- Open Photos in Player Configuration --
    const btnLibrary = document.getElementById("btn-library-photos-in-player");
    function updatePhotoPlayerBtnStyle(btn, active) {
        if (!btn) return;
        if (active) {
            btn.style.color = "var(--accent)";
            btn.style.borderColor = "rgba(6,182,212,0.4)";
        } else {
            btn.style.color = "var(--text-muted)";
            btn.style.borderColor = "rgba(100,100,120,0.25)";
        }
    }
    if (btnLibrary) {
        btnLibrary.addEventListener("click", () => {
            STATE.openPhotosInPlayer = !STATE.openPhotosInPlayer;
        });
        updatePhotoPlayerBtnStyle(btnLibrary, STATE.openPhotosInPlayer);
    }

    STATE.on("openPhotosInPlayerChanged", (openInPlayer) => {
        const btnL = document.getElementById("btn-library-photos-in-player");
        updatePhotoPlayerBtnStyle(btnL, openInPlayer);
        
        const chkS = document.getElementById("chk-search-photos-in-player");
        if (chkS) chkS.checked = openInPlayer;
    });

    // ── CONFIGURAÇÃO DE SIDEBARS RETRÁTEIS ──
    const sidebarLeft = document.getElementById("sidebar-left");
    const sidebarInspector = document.getElementById("inspector-panel");
    const sidebarRight = document.getElementById("sidebar-right");
    const timelinePanel = document.getElementById("timeline-panel");
    
    const toggleLeft = document.getElementById("toggle-left");
    const toggleInspector = document.getElementById("toggle-inspector");
    const toggleRight = document.getElementById("toggle-right");
    const toggleTimeline = document.getElementById("toggle-timeline");
    
    const reopenLeft = document.getElementById("reopen-left");
    const reopenInspector = document.getElementById("reopen-inspector");
    const reopenRight = document.getElementById("reopen-right");
    const reopenTimeline = document.getElementById("reopen-timeline");

    // Biblioteca, Ajustes e Painel Lateral: o WorkspaceManager recolhe onde o painel estiver
    // (coluna, pilha ou janela destacada) e guarda o estado para reabrir igual.
    const SIDE_PANELS = { left: "sidebar-left", inspector: "inspector-panel", right: "sidebar-right" };

    const collapseSidebar = (side) => {
        if (SIDE_PANELS[side]) {
            // Se o inspetor de mídia da Biblioteca estiver aberto, fecha primeiro para restaurar players
            if (side === "left" && window.libraryManager && window.libraryManager.mediaInspectorActive) {
                window.libraryManager.closeMediaInspector();
            }
            window.workspaceManager?.setPanelCollapsed(SIDE_PANELS[side], true);
        } else if (side === "timeline" && timelinePanel && reopenTimeline) {
            if (timelinePanel.ownerDocument !== document) return;
            timelinePanel.classList.add("collapsed");
            reopenTimeline.style.display = "block";
            // Numa faixa (F2c), os vizinhos ocupam o espaço e a linha fica no lugar dela.
            window.workspaceManager?.applyAllCollapse?.();
            window.dispatchEvent(new Event("resize"));
        }
    };
    
    const expandSidebar = (side) => {
        if (SIDE_PANELS[side]) {
            window.workspaceManager?.setPanelCollapsed(SIDE_PANELS[side], false);
        } else if (side === "timeline" && timelinePanel && reopenTimeline) {
            if (timelinePanel.ownerDocument !== document) return;
            timelinePanel.classList.remove("collapsed");
            reopenTimeline.style.display = "none";
            window.workspaceManager?.applyAllCollapse?.();
            window.dispatchEvent(new Event("resize"));
        }
    };

    // Fluxos que entregam resultado nos painéis laterais precisam
    // poder revelá-los: resultado renderizado em painel recolhido = "não aconteceu nada".
    window.collapseSidebar = collapseSidebar;
    window.expandSidebar = expandSidebar;
    // Barra fina (panelRail.js): aberta → barra → linha. Na barra, "mostrar o painel" abre por cima.
    const panelRail = new PanelRail({
        workspaceManager: window.workspaceManager,
        collapse: (panelId) => collapseSidebar(Object.keys(SIDE_PANELS).find(k => SIDE_PANELS[k] === panelId)),
        beforeHide: (panelId) => {
            if (panelId === "sidebar-left" && window.libraryManager && window.libraryManager.mediaInspectorActive) {
                window.libraryManager.closeMediaInspector();
            }
        }
    });
    window.panelRail = panelRail;
    panelRail.init();

    window.expandLeftPanel = () => { expandSidebar("left"); panelRail.reveal("sidebar-left"); };
    window.expandInspectorPanel = () => { expandSidebar("inspector"); panelRail.reveal("inspector-panel"); };
    window.expandRightPanel = () => { expandSidebar("right"); panelRail.reveal("sidebar-right"); };

    if (toggleLeft) toggleLeft.addEventListener("click", () => panelRail.stepDown("sidebar-left"));
    if (toggleInspector) toggleInspector.addEventListener("click", () => panelRail.stepDown("inspector-panel"));
    if (toggleRight) toggleRight.addEventListener("click", () => panelRail.stepDown("sidebar-right"));
    if (toggleTimeline) toggleTimeline.addEventListener("click", () => collapseSidebar("timeline"));
    
    if (reopenLeft) reopenLeft.addEventListener("click", () => expandSidebar("left"));
    if (reopenInspector) reopenInspector.addEventListener("click", () => expandSidebar("inspector"));
    if (reopenRight) reopenRight.addEventListener("click", () => expandSidebar("right"));
    if (reopenTimeline) reopenTimeline.addEventListener("click", () => expandSidebar("timeline"));

    // Duplo clique no espaço vazio do cabeçalho das abas/sidebars (Biblioteca, Ajustes, Falas)
    [
        { panelId: "sidebar-left", toggleBtnId: "toggle-left", side: "left" },
        { panelId: "inspector-panel", toggleBtnId: "toggle-inspector", side: "inspector" },
        { panelId: "sidebar-right", toggleBtnId: "toggle-right", side: "right" }
    ].forEach(({ panelId, toggleBtnId, side }) => {
        const panel = document.getElementById(panelId);
        if (!panel) return;
        const headers = panel.querySelectorAll(".sidebar-header");
        headers.forEach(header => {
            header.addEventListener("dblclick", (e) => {
                if (e.target.closest("button, input, select, option, label, a, .tab-btn, .media-tabs, .btn-icon, .btn-toggle-sidebar, #s3-status-indicator")) return;
                e.preventDefault();
                const sel = window.getSelection();
                if (sel && sel.rangeCount > 0) {
                    sel.removeAllRanges();
                }
                // Ctrl + duplo clique no cabeçalho da biblioteca recolhe o cabeçalho
                if ((panelId === "sidebar-left" && (e.ctrlKey || e.metaKey)) || (header.id === "library-sidebar-header" && (e.ctrlKey || e.metaKey))) {
                    e.stopPropagation();
                    if (typeof window.toggleLibraryHeader === "function") {
                        window.toggleLibraryHeader(true);
                    }
                    return;
                }
                const btn = header.querySelector(".btn-toggle-sidebar") || panel.querySelector(".btn-toggle-sidebar") || document.getElementById(toggleBtnId);
                if (btn) {
                    btn.click();
                } else {
                    collapseSidebar(side);
                }
            });
        });
    });

    // ── CONFIGURAÇÃO DE RETRAÇÃO DO NOVO TOOLBAR E CABEÇALHOS DA TIMELINE ──
    const timelineActionsSidebar = document.getElementById("timeline-actions-sidebar");
    const timelineHeadersSidebar = document.getElementById("timeline-headers-sidebar");
    const btnToggleToolbar = document.getElementById("btn-toggle-toolbar");
    const btnToggleHeaders = document.getElementById("btn-toggle-headers");
    const reopenToolbar = document.getElementById("reopen-toolbar");
    const reopenHeaders = document.getElementById("reopen-headers");
    const btnCycleColumns = document.getElementById("btn-cycle-columns");

    if (btnToggleToolbar && timelineActionsSidebar && reopenToolbar) {
        btnToggleToolbar.addEventListener("click", () => {
            timelineActionsSidebar.classList.add("collapsed");
            reopenToolbar.style.display = "block";
            window.dispatchEvent(new Event("resize"));
        });
    }

    if (reopenToolbar && timelineActionsSidebar) {
        reopenToolbar.addEventListener("click", () => {
            timelineActionsSidebar.classList.remove("collapsed");
            reopenToolbar.style.display = "none";
            window.dispatchEvent(new Event("resize"));
        });
    }

    // Duplo clique no espaço vazio da barra de ferramentas recolhe a barra
    if (timelineActionsSidebar && btnToggleToolbar) {
        timelineActionsSidebar.addEventListener("dblclick", (e) => {
            if (e.target.closest("button, input, select, .toolbar-submenu-flyout, .btn-toolbar-action")) return;
            e.preventDefault();
            window.getSelection()?.removeAllRanges();
            btnToggleToolbar.click();
        });
    }

    if (timelineActionsSidebar) {
        let targetScrollTop = timelineActionsSidebar.scrollTop;
        let isSmoothScrolling = false;

        const smoothScrollLoop = () => {
            const current = timelineActionsSidebar.scrollTop;
            const diff = targetScrollTop - current;
            if (Math.abs(diff) > 0.4) {
                // Interpolação amortecida (lerp 0.22): desaceleração fluida sem solavancos
                timelineActionsSidebar.scrollTop = current + diff * 0.22;
                requestAnimationFrame(smoothScrollLoop);
            } else {
                timelineActionsSidebar.scrollTop = targetScrollTop;
                isSmoothScrolling = false;
            }
        };

        timelineActionsSidebar.addEventListener("wheel", (e) => {
            if (!timelineActionsSidebar.classList.contains("horizontal-toolbar")) {
                e.preventDefault();
                e.stopPropagation();

                let delta = e.deltaY;
                if (e.deltaMode === 1) delta *= 22; // normalização por linha
                else if (e.deltaMode === 2) delta *= 75; // normalização por página
                else delta *= 0.7; // amortecimento para trackpads/touchwheels

                const maxScroll = Math.max(0, timelineActionsSidebar.scrollHeight - timelineActionsSidebar.clientHeight);
                if (!isSmoothScrolling) {
                    targetScrollTop = timelineActionsSidebar.scrollTop;
                }
                targetScrollTop = Math.max(0, Math.min(maxScroll, targetScrollTop + delta));

                if (!isSmoothScrolling) {
                    isSmoothScrolling = true;
                    requestAnimationFrame(smoothScrollLoop);
                }
            }
        }, { passive: false });
    }

    if (btnToggleHeaders && timelineHeadersSidebar && reopenHeaders) {
        btnToggleHeaders.addEventListener("click", () => {
            timelineHeadersSidebar.classList.add("collapsed");
            reopenHeaders.style.display = "block";
            window.dispatchEvent(new Event("resize"));
        });
    }

    if (reopenHeaders && timelineHeadersSidebar) {
        reopenHeaders.addEventListener("click", () => {
            timelineHeadersSidebar.classList.remove("collapsed");
            reopenHeaders.style.display = "none";
            window.dispatchEvent(new Event("resize"));
        });
    }

    // Duplo clique no espaço vazio do cabeçalho de pistas recolhe as pistas
    if (timelineHeadersSidebar && btnToggleHeaders) {
        timelineHeadersSidebar.addEventListener("dblclick", (e) => {
            if (e.target.closest("button, input, select, .track-name-label, .track-resize-handle, .resize-handle, .track-controls, .track-vol-slider, .track-meter")) return;
            e.preventDefault();
            window.getSelection()?.removeAllRanges();
            btnToggleHeaders.click();
        });
    }

    // ── CONFIGURAÇÃO DE RETRAÇÃO DO CABEÇALHO SUPERIOR DA TIMELINE ──
    const timelineHeaderBar = document.getElementById("timeline-header-bar");
    const btnToggleTimelineHeader = document.getElementById("btn-toggle-timeline-header");
    const reopenTimelineHeader = document.getElementById("reopen-timeline-header");

    if (btnToggleTimelineHeader && timelineHeaderBar && reopenTimelineHeader) {
        btnToggleTimelineHeader.addEventListener("click", (e) => {
            e.stopPropagation();
            timelineHeaderBar.classList.add("collapsed");
            reopenTimelineHeader.style.display = "block";
            localStorage.setItem("capiau_timeline_header_collapsed", "true");
            window.dispatchEvent(new Event("resize"));
        });
    }

    if (reopenTimelineHeader && timelineHeaderBar) {
        reopenTimelineHeader.addEventListener("click", () => {
            timelineHeaderBar.classList.remove("collapsed");
            reopenTimelineHeader.style.display = "none";
            localStorage.setItem("capiau_timeline_header_collapsed", "false");
            window.dispatchEvent(new Event("resize"));
        });
    }

    // Duplo clique no espaço vazio da barra superior da timeline recolhe o cabeçalho (ou timeline inteira com Alt/Shift)
    if (timelineHeaderBar && btnToggleTimelineHeader) {
        timelineHeaderBar.addEventListener("dblclick", (e) => {
            if (e.target.closest("button, input, select, option, label, a, .slider-control-item, .track-height-slider-compact, .timeline-zoom-slider-compact, #timeline-title-group, .timeline-timecode-box, .interactive-timecode, .timecode-inline-input")) return;
            e.preventDefault();
            window.getSelection()?.removeAllRanges();
            if (e.altKey || e.shiftKey) {
                const toggleTimeline = document.getElementById("toggle-timeline");
                if (toggleTimeline) {
                    toggleTimeline.click();
                    return;
                }
            }
            btnToggleTimelineHeader.click();
        });
    }

    if (localStorage.getItem("capiau_timeline_header_collapsed") === "true" && timelineHeaderBar && reopenTimelineHeader) {
        timelineHeaderBar.classList.add("collapsed");
        reopenTimelineHeader.style.display = "block";
    }

    // Alternar colunas do toolbar vertical (1 ou 2 colunas de botões)
    if (btnCycleColumns && timelineActionsSidebar) {
        btnCycleColumns.addEventListener("click", () => {
            if (timelineActionsSidebar.classList.contains("cols-1")) {
                timelineActionsSidebar.classList.remove("cols-1");
                timelineActionsSidebar.classList.add("cols-2");
            } else {
                timelineActionsSidebar.classList.remove("cols-2");
                timelineActionsSidebar.classList.add("cols-1");
            }
            window.dispatchEvent(new Event("resize"));
        });
    }

    // ── GATILHO E SINCRONIZAÇÃO DE RENOMEAR TIMELINE ──
    const btnRenameTimeline = document.getElementById("btn-rename-timeline");
    const timelineNameInput = document.getElementById("timeline-name-input");
    const timelineNameDisplay = document.getElementById("timeline-name-display");
    const timelineTitleGroup = document.getElementById("timeline-title-group");

    const doRenameTimeline = async (e = null) => {
        const btn = (e && (e.currentTarget || e.target)) || btnRenameTimeline || timelineTitleGroup;
        const currentName = timelineNameInput ? timelineNameInput.value : (timelineNameDisplay ? timelineNameDisplay.textContent : "Rascunho Making Of #1");
        const newName = await (window.showPromptDialog || showPromptDialog)({
            targetEl: btn,
            title: "Renomear Timeline",
            message: "Digite o novo nome para esta timeline:",
            defaultValue: currentName,
            confirmText: "Renomear"
        });
        if (newName !== null && newName.trim() !== "") {
            const clean = newName.trim();
            if (window.sequenceTabsManager && typeof window.sequenceTabsManager.renameSequence === "function") {
                await window.sequenceTabsManager.renameSequence(null, clean);
            }
            if (timelineNameInput) {
                timelineNameInput.value = clean;
                timelineNameInput.dispatchEvent(new Event("change"));
            }
            if (timelineNameDisplay) {
                timelineNameDisplay.textContent = clean;
            }
            if (btnRenameTimeline) {
                btnRenameTimeline.setAttribute("data-tooltip", `Renomear Timeline (Atual: ${clean})`);
            }
            if (typeof window.showToast === "function") {
                window.showToast(`Timeline renomeada para "${clean}"`, "info", btn);
            }
        }
    };

    if (btnRenameTimeline) {
        btnRenameTimeline.addEventListener("click", (e) => {
            e.stopPropagation();
            doRenameTimeline();
        });
    }

    if (timelineTitleGroup) {
        timelineTitleGroup.addEventListener("click", (e) => {
            // Evita disparar se clicou diretamente no botão que já tem handler próprio
            if (e.target.closest("#btn-rename-timeline")) return;
            doRenameTimeline();
        });
    }

    if (timelineNameInput) {
        timelineNameInput.addEventListener("change", () => {
            if (timelineNameDisplay) timelineNameDisplay.textContent = timelineNameInput.value;
            if (btnRenameTimeline) btnRenameTimeline.setAttribute("data-tooltip", `Renomear Timeline (Atual: ${timelineNameInput.value})`);
        });
        if (timelineNameDisplay && timelineNameInput.value) {
            timelineNameDisplay.textContent = timelineNameInput.value;
        }
        if (btnRenameTimeline && timelineNameInput.value) {
            btnRenameTimeline.setAttribute("data-tooltip", `Renomear Timeline (Atual: ${timelineNameInput.value})`);
        }
    }

    // ── DROPDOWN DE OPÇÕES DE VISUALIZAÇÃO DA TIMELINE ──
    const btnViewOptions = document.getElementById("btn-timeline-view-options");
    const viewOptionsDropdown = document.getElementById("timeline-view-options-dropdown");
    if (btnViewOptions && viewOptionsDropdown) {
        // Garante que o dropdown resida no body para evitar qualquer corte por overflow: hidden
        const targetDoc = btnViewOptions.ownerDocument || document;
        if (viewOptionsDropdown.parentElement !== targetDoc.body) {
            targetDoc.body.appendChild(viewOptionsDropdown);
        }

        const positionViewOptionsDropdown = () => {
            const isVisible = viewOptionsDropdown.classList.contains("visible") || viewOptionsDropdown.style.display === "flex";
            if (!isVisible) return;

            const doc = btnViewOptions.ownerDocument || document;
            const win = doc.defaultView || window;
            const btnRect = btnViewOptions.getBoundingClientRect();
            const menuRect = viewOptionsDropdown.getBoundingClientRect();
            const menuWidth = menuRect.width || 236;
            const menuHeight = menuRect.height || 260;

            // Alinhamento horizontal: ancorado no início do botão e contido na viewport
            let left = btnRect.left;
            if (left + menuWidth > win.innerWidth - 8) {
                left = win.innerWidth - menuWidth - 8;
            }
            if (left < 8) {
                left = 8;
            }

            // Alinhamento vertical inteligente:
            // Tenta abrir para baixo do botão
            let top = btnRect.bottom + 6;
            const fitsBelow = (top + menuHeight <= win.innerHeight - 8);
            const fitsAbove = (btnRect.top - menuHeight - 6 >= 8);

            if (!fitsBelow && fitsAbove) {
                // Inverte para cima se não couber embaixo (previne corte no rodapé)
                top = btnRect.top - menuHeight - 6;
            } else if (!fitsBelow && !fitsAbove) {
                // Em viewports muito comprimidas, clampa dentro da tela visível
                top = Math.max(8, win.innerHeight - menuHeight - 8);
            }

            viewOptionsDropdown.style.top = `${Math.round(top)}px`;
            viewOptionsDropdown.style.left = `${Math.round(left)}px`;
        };

        const openViewOptions = () => {
            // Fecha outros menus de contexto abertos
            document.querySelectorAll(".custom-context-menu").forEach(m => m.remove());

            // Esconde tooltip global para não sobrepor o botão
            const globalTooltip = document.getElementById("global-tooltip");
            if (globalTooltip) {
                globalTooltip.classList.remove("visible");
                globalTooltip.style.display = "none";
            }

            viewOptionsDropdown.classList.add("visible");
            viewOptionsDropdown.style.display = "flex";
            btnViewOptions.classList.add("active");
            positionViewOptionsDropdown();
        };

        const closeViewOptions = () => {
            viewOptionsDropdown.classList.remove("visible");
            viewOptionsDropdown.style.display = "none";
            btnViewOptions.classList.remove("active");
        };

        btnViewOptions.addEventListener("click", (e) => {
            e.stopPropagation();
            const isVisible = viewOptionsDropdown.classList.contains("visible") || viewOptionsDropdown.style.display === "flex";
            if (isVisible) {
                closeViewOptions();
            } else {
                openViewOptions();
            }
        });

        // Esconde ao clicar fora usando pointerdown
        document.addEventListener("pointerdown", (e) => {
            const isVisible = viewOptionsDropdown.classList.contains("visible") || viewOptionsDropdown.style.display === "flex";
            if (isVisible) {
                if (!viewOptionsDropdown.contains(e.target) && !btnViewOptions.contains(e.target)) {
                    closeViewOptions();
                }
            }
        });

        // Fecha com tecla Escape
        document.addEventListener("keydown", (e) => {
            if (e.key === "Escape") {
                const isVisible = viewOptionsDropdown.classList.contains("visible") || viewOptionsDropdown.style.display === "flex";
                if (isVisible) {
                    closeViewOptions();
                }
            }
        });

        // Reposiciona se a janela for redimensionada enquanto aberto
        window.addEventListener("resize", () => {
            const isVisible = viewOptionsDropdown.classList.contains("visible") || viewOptionsDropdown.style.display === "flex";
            if (isVisible) {
                positionViewOptionsDropdown();
            }
        });

        // Reposiciona se o layout da timeline for alterado
        const syncDropdownReposition = () => {
            const isVisible = viewOptionsDropdown.classList.contains("visible") || viewOptionsDropdown.style.display === "flex";
            if (isVisible) {
                requestAnimationFrame(positionViewOptionsDropdown);
            }
        };

        window.addEventListener("timelineLayoutChanged", syncDropdownReposition);
        window.positionTimelineViewOptions = positionViewOptionsDropdown;
        window.closeTimelineViewOptions = closeViewOptions;

        // Configura estados iniciais no DOM a partir de TIMELINE_STATE
        const chkFollow = document.getElementById("chk-timeline-follow-playhead");
        const selectScrollMode = document.getElementById("select-timeline-scroll-mode");
        const groupSmoothAnchor = document.getElementById("group-timeline-smooth-anchor");
        const sliderSmoothAnchor = document.getElementById("slider-timeline-smooth-anchor");
        const labelSmoothAnchor = document.getElementById("label-smooth-anchor-pct");

        const updateSmoothAnchorVisibility = () => {
            const isFollow = chkFollow ? chkFollow.checked : !!TIMELINE_STATE.followPlayhead;
            const isSmooth = (selectScrollMode ? selectScrollMode.value : TIMELINE_STATE.followPlayheadMode) === "smooth";
            if (groupSmoothAnchor) {
                groupSmoothAnchor.style.display = (isFollow && isSmooth) ? "flex" : "none";
            }
        };

        if (chkFollow) {
            chkFollow.checked = !!TIMELINE_STATE.followPlayhead;
            chkFollow.addEventListener("change", (e) => {
                TIMELINE_STATE.toggleFollowPlayhead(e.target.checked);
                updateSmoothAnchorVisibility();
                if (window.timelineInteraction && typeof window.timelineInteraction.updateFollowPlayheadButton === "function") {
                    window.timelineInteraction.updateFollowPlayheadButton();
                }
                syncDropdownReposition();
            });
        }

        if (selectScrollMode) {
            selectScrollMode.value = TIMELINE_STATE.followPlayheadMode || "page";
            selectScrollMode.addEventListener("change", (e) => {
                TIMELINE_STATE.setFollowPlayheadMode(e.target.value);
                updateSmoothAnchorVisibility();
                syncDropdownReposition();
            });
        }

        if (sliderSmoothAnchor) {
            const initialAnchorPct = Math.round((TIMELINE_STATE.smoothScrollAnchor || 0.5) * 100);
            sliderSmoothAnchor.value = initialAnchorPct;
            if (labelSmoothAnchor) labelSmoothAnchor.textContent = `${initialAnchorPct}%`;

            sliderSmoothAnchor.addEventListener("input", (e) => {
                const val = parseInt(e.target.value, 10);
                if (labelSmoothAnchor) labelSmoothAnchor.textContent = `${val}%`;
                // Preview dinâmico imediato: reposiciona a agulha na posição exata da viewport
                TIMELINE_STATE.previewSmoothScrollAnchor(val / 100);
            });
        }

        updateSmoothAnchorVisibility();

        // Ouvintes reativos para atualizações externas (atalhos de teclado ou botões de toolbar)
        STATE.on("timelineFollowPlayheadChanged", (enabled) => {
            if (chkFollow) chkFollow.checked = !!enabled;
            updateSmoothAnchorVisibility();
        });
        STATE.on("timelineFollowPlayheadModeChanged", (mode) => {
            if (selectScrollMode) selectScrollMode.value = mode;
            updateSmoothAnchorVisibility();
        });
        STATE.on("timelineSmoothAnchorChanged", (anchor) => {
            const pct = Math.round(anchor * 100);
            if (sliderSmoothAnchor) sliderSmoothAnchor.value = pct;
            if (labelSmoothAnchor) labelSmoothAnchor.textContent = `${pct}%`;
        });

        const chkHover = document.getElementById("chk-timeline-hover-preview");
        if (chkHover) {
            chkHover.checked = !!TIMELINE_STATE.hoverPreviewEnabled;
            chkHover.addEventListener("change", (e) => {
                TIMELINE_STATE.toggleHoverPreview(e.target.checked);
            });
        }

        const chkMuteHidden = document.getElementById("chk-timeline-mute-hidden");
        if (chkMuteHidden) {
            chkMuteHidden.checked = !!TIMELINE_STATE.muteHiddenTracksPlayback;
            chkMuteHidden.addEventListener("change", (e) => {
                TIMELINE_STATE.setMuteHiddenTracksPlayback(e.target.checked);
            });
        }

        const chkAutoTransform = document.getElementById("chk-auto-transform-overlay");
        if (chkAutoTransform) {
            chkAutoTransform.checked = !!TIMELINE_STATE.autoTransformOverlay;
            chkAutoTransform.addEventListener("change", (e) => {
                TIMELINE_STATE.toggleAutoTransformOverlay(e.target.checked);
                if (window.showToast) {
                    window.showToast(
                        e.target.checked
                            ? "Alças de Transformação: Automático (ao selecionar clipe)"
                            : "Alças de Transformação: Manual (Ctrl+Clique no Preview)",
                        "info"
                    );
                }
            });
        }
        STATE.on("timelineAutoTransformOverlayChanged", (enabled) => {
            if (chkAutoTransform) chkAutoTransform.checked = !!enabled;
        });

        const chkShowInOutBadge = document.getElementById("chk-timeline-show-inout-badge");
        if (chkShowInOutBadge) {
            chkShowInOutBadge.checked = !!TIMELINE_STATE.showInOutRulerBadge;
            chkShowInOutBadge.addEventListener("change", (e) => {
                TIMELINE_STATE.toggleShowInOutRulerBadge(e.target.checked);
                if (window.showToast) {
                    window.showToast(
                        e.target.checked
                            ? "Badge IN/OUT: Sempre visível na régua"
                            : "Badge IN/OUT: Apenas durante ajuste (puxar colchetes)",
                        "info"
                    );
                }
            });
        }
        STATE.on("timelineShowInOutRulerBadgeChanged", (enabled) => {
            if (chkShowInOutBadge) chkShowInOutBadge.checked = !!enabled;
            if (window.timelineRenderer) window.timelineRenderer.requestRedraw();
        });

        const selectDensity = document.getElementById("select-timeline-thumbs-density");
        if (selectDensity) {
            selectDensity.value = TIMELINE_STATE.thumbnailMode || (TIMELINE_STATE.globalThumbnailsInterval === 0 ? "none" : "continuous");
            selectDensity.addEventListener("change", (e) => {
                TIMELINE_STATE.setGlobalThumbnailMode(e.target.value);
            });
        }

        // Reposiciona se checkboxes de layout forem clicados
        [
            "chk-timeline-toolbar-top",
            "chk-timeline-expand-left",
            "chk-timeline-expand-right",
            "chk-timeline-bottom-full"
        ].forEach(id => {
            const el = document.getElementById(id);
            if (el) {
                el.addEventListener("change", syncDropdownReposition);
            }
        });

        // Função para mudar a posição da barra de ferramentas da timeline
        function setTimelineToolbarPosition(isTop) {
            const toolbar = document.getElementById("timeline-actions-sidebar");
            const reopen = document.getElementById("reopen-toolbar");
            const tPanel = document.getElementById("timeline-panel");
            const trackArea = tPanel ? tPanel.querySelector(".timeline-track-area") : null;
            const canvasWrapper = tPanel ? tPanel.querySelector(".timeline-canvas-wrapper") : null;

            if (!toolbar || !reopen || !tPanel) return;

            if (isTop) {
                // Mover para o topo do timeline-panel (antes de timeline-track-area)
                if (trackArea) {
                    tPanel.insertBefore(reopen, trackArea);
                    tPanel.insertBefore(toolbar, trackArea);
                } else {
                    tPanel.appendChild(reopen);
                    tPanel.appendChild(toolbar);
                }
                toolbar.classList.add("horizontal-toolbar");
                reopen.classList.add("horizontal-restore-line");
            } else {
                // Mover de volta para dentro do timeline-canvas-wrapper (no início dele)
                if (canvasWrapper) {
                    canvasWrapper.insertBefore(reopen, canvasWrapper.firstChild);
                    canvasWrapper.insertBefore(toolbar, canvasWrapper.firstChild);
                }
                toolbar.classList.remove("horizontal-toolbar");
                reopen.classList.remove("horizontal-restore-line");
            }
            window.dispatchEvent(new Event("resize"));
        }
        window.setTimelineToolbarPosition = setTimelineToolbarPosition;

        // Suíte NLE Clássica: garantir que por padrão a barra de ferramentas fique na posição clássica vertical à esquerda
        if (localStorage.getItem("capiau_nle_suite_toolbar_v1") !== "true") {
            localStorage.setItem("capiau_nle_suite_toolbar_v1", "true");
            localStorage.removeItem("capiau_timeline_toolbar_top");
        }

        const chkToolbarTop = document.getElementById("chk-timeline-toolbar-top");
        if (chkToolbarTop) {
            const isTopSaved = localStorage.getItem("capiau_timeline_toolbar_top") === "true";
            chkToolbarTop.checked = isTopSaved;
            setTimelineToolbarPosition(isTopSaved);

            chkToolbarTop.addEventListener("change", (e) => {
                const isChecked = e.target.checked;
                localStorage.setItem("capiau_timeline_toolbar_top", isChecked);
                setTimelineToolbarPosition(isChecked);
            });
        }
    }

    // ── CONTROLE DO CABEÇALHO E FILTROS DA BIBLIOTECA (RECOLHIMENTO, BUSCA E SELETORES) ──
    function setLibraryFiltersCollapsed(collapsed) {
        if (!sidebarLeft) return;
        const btnToggleFilters = document.getElementById("btn-toggle-library-filters");
        sidebarLeft.classList.toggle("filters-collapsed", collapsed);
        if (btnToggleFilters) {
            const icon = btnToggleFilters.querySelector("i");
            if (icon) {
                icon.className = collapsed ? "fa-solid fa-eye-slash" : "fa-solid fa-eye";
            }
            const tip = collapsed ? "Mostrar Filtros/Abas" : "Ocultar Filtros/Abas";
            btnToggleFilters.title = tip;
            btnToggleFilters.setAttribute("data-tooltip", tip);
        }

        // Mover busca e seletores de tipo de mídia para o cabeçalho da biblioteca ou de volta para a barra
        const compactControls = document.getElementById("library-header-compact-controls");
        const searchAreaWrapper = document.getElementById("library-search-area-wrapper");
        const mediaTypeFilterChips = document.getElementById("media-type-filter-chips");
        const filterBarRow1 = document.getElementById("library-filter-bar-row1");
        const btnDisplaySettings = document.getElementById("btn-library-display-settings");

        if (collapsed) {
            if (compactControls) {
                if (searchAreaWrapper && searchAreaWrapper.parentElement !== compactControls) {
                    compactControls.appendChild(searchAreaWrapper);
                }
                if (mediaTypeFilterChips && mediaTypeFilterChips.parentElement !== compactControls) {
                    compactControls.appendChild(mediaTypeFilterChips);
                }
                compactControls.style.display = "flex";
            }
        } else {
            if (filterBarRow1) {
                if (searchAreaWrapper && searchAreaWrapper.parentElement !== filterBarRow1) {
                    filterBarRow1.prepend(searchAreaWrapper);
                }
                if (mediaTypeFilterChips && mediaTypeFilterChips.parentElement !== filterBarRow1) {
                    if (btnDisplaySettings && btnDisplaySettings.parentElement === filterBarRow1) {
                        btnDisplaySettings.after(mediaTypeFilterChips);
                    } else {
                        filterBarRow1.appendChild(mediaTypeFilterChips);
                    }
                }
            }
            if (compactControls) {
                compactControls.style.display = "none";
            }
        }

        try { localStorage.setItem("capiau_library_filters_collapsed", collapsed ? "true" : "false"); } catch (e) {}
        window.dispatchEvent(new Event("resize"));
    }

    function toggleLibraryHeader(forceState) {
        if (!sidebarLeft) return;
        const isCurrentlyCollapsed = sidebarLeft.classList.contains("library-header-collapsed");
        const targetCollapsed = typeof forceState === "boolean" ? forceState : !isCurrentlyCollapsed;

        if (targetCollapsed) {
            // Ao recolher o cabeçalho: ocultar filtros e abas quando não estiverem ocultados
            if (!sidebarLeft.classList.contains("filters-collapsed")) {
                setLibraryFiltersCollapsed(true);
            }
            sidebarLeft.classList.add("library-header-collapsed");
            const reopenLine = document.getElementById("reopen-library-header");
            if (reopenLine) reopenLine.style.display = "flex";
            try { localStorage.setItem("capiau_library_header_collapsed", "true"); } catch (e) {}
        } else {
            sidebarLeft.classList.remove("library-header-collapsed");
            const reopenLine = document.getElementById("reopen-library-header");
            if (reopenLine) reopenLine.style.display = "none";
            try { localStorage.setItem("capiau_library_header_collapsed", "false"); } catch (e) {}
        }
        window.dispatchEvent(new Event("resize"));
    }

    window.setLibraryFiltersCollapsed = setLibraryFiltersCollapsed;
    window.toggleLibraryHeader = toggleLibraryHeader;

    // Botão de alternar filtros/abas da biblioteca
    const btnToggleFilters = document.getElementById("btn-toggle-library-filters");
    if (btnToggleFilters && sidebarLeft) {
        btnToggleFilters.addEventListener("click", (e) => {
            e.stopPropagation();
            const willCollapse = !sidebarLeft.classList.contains("filters-collapsed");
            setLibraryFiltersCollapsed(willCollapse);
        });
    }

    // Botão de setinha line icon para recolher o cabeçalho da biblioteca
    const btnCollapseLibraryHeader = document.getElementById("btn-collapse-library-header");
    if (btnCollapseLibraryHeader) {
        const handleCollapse = (e) => {
            e.stopPropagation();
            toggleLibraryHeader(true);
        };
        btnCollapseLibraryHeader.addEventListener("click", handleCollapse);
        btnCollapseLibraryHeader.addEventListener("dblclick", (e) => {
            e.stopPropagation();
            e.preventDefault();
            toggleLibraryHeader(true);
        });
    }

    // Botão de overflow '+' para ferramentas e ações secundárias da biblioteca quando compacto
    const btnLibraryMoreActions = document.getElementById("btn-library-more-actions");
    let libraryMoreFlyout = null;

    function closeLibraryMoreFlyout() {
        if (libraryMoreFlyout && libraryMoreFlyout.parentNode) {
            libraryMoreFlyout.parentNode.removeChild(libraryMoreFlyout);
        }
        libraryMoreFlyout = null;
        if (btnLibraryMoreActions) {
            btnLibraryMoreActions.classList.remove("active");
            btnLibraryMoreActions.setAttribute("aria-expanded", "false");
        }
    }

    function openLibraryMoreFlyout() {
        closeLibraryMoreFlyout();
        if (!btnLibraryMoreActions) return;

        const flyout = document.createElement("div");
        flyout.className = "library-more-flyout";
        flyout.setAttribute("role", "dialog");
        flyout.setAttribute("aria-label", "Mais Ferramentas da Biblioteca");

        const realSearchInput = document.getElementById("library-search-input");
        const currentSearchVal = realSearchInput ? realSearchInput.value : "";
        const activeChip = document.querySelector(".media-type-filter-chips .chip-filter.active");
        const activeType = activeChip ? (activeChip.getAttribute("data-type-filter") || "all") : "all";

        flyout.innerHTML = `
            <div class="flyout-search-container">
                <i class="fa-solid fa-magnifying-glass search-icon"></i>
                <input type="text" class="flyout-search-input" placeholder="Buscar mídias..." value="${currentSearchVal ? currentSearchVal.replace(/"/g, '&quot;') : ''}">
            </div>
            <div class="flyout-section-title">Filtrar Mídia</div>
            <div class="flyout-chips-container" style="display: flex; gap: var(--sp-4); padding: var(--sp-4) var(--sp-6);">
                <button type="button" class="flyout-media-chip ${activeType === 'all' ? 'active' : ''}" data-type-filter="all" title="Todas as Mídias">
                    <i class="fa-solid fa-layer-group"></i> <span>Todas</span>
                </button>
                <button type="button" class="flyout-media-chip ${activeType === 'video' ? 'active' : ''}" data-type-filter="video" title="Vídeos">
                    <i class="fa-solid fa-film"></i> <span>Vídeos</span>
                </button>
                <button type="button" class="flyout-media-chip ${activeType === 'photo' ? 'active' : ''}" data-type-filter="photo" title="Fotos">
                    <i class="fa-solid fa-camera"></i> <span>Fotos</span>
                </button>
                <button type="button" class="flyout-media-chip ${activeType === 'audio' ? 'active' : ''}" data-type-filter="audio" title="Áudios">
                    <i class="fa-solid fa-music"></i> <span>Áudios</span>
                </button>
            </div>
            <div class="flyout-menu-divider"></div>
            <div class="flyout-section-title">Ações da Biblioteca</div>
            <button type="button" class="flyout-menu-item" data-action="reload">
                <i class="fa-solid fa-arrows-rotate"></i>
                <span>Recarregar Biblioteca</span>
            </button>
            <button type="button" class="flyout-menu-item" data-action="import">
                <i class="fa-solid fa-plus"></i>
                <span>Importar Pasta / HD</span>
            </button>
            <button type="button" class="flyout-menu-item" data-action="s3">
                <i class="fa-solid fa-cloud"></i>
                <span>Status da Nuvem / S3</span>
            </button>
            <div class="flyout-menu-divider"></div>
            <div class="flyout-section-title">Visualização & Painel</div>
            <button type="button" class="flyout-menu-item" data-action="studio">
                <i class="fa-solid fa-expand"></i>
                <span>Layout Estúdio</span>
            </button>
            <button type="button" class="flyout-menu-item" data-action="popout">
                <i class="fa-solid fa-up-right-from-square"></i>
                <span>Destacar Biblioteca</span>
            </button>
            <button type="button" class="flyout-menu-item" data-action="dual">
                <i class="fa-solid fa-table-columns"></i>
                <span>Janela Dupla</span>
            </button>
            <button type="button" class="flyout-menu-item" data-action="collapse-header">
                <i class="fa-solid fa-chevron-up"></i>
                <span>Recolher Cabeçalho</span>
            </button>
            <button type="button" class="flyout-menu-item" data-action="toggle-filters">
                <i class="fa-solid fa-eye"></i>
                <span>Alternar Filtros e Abas</span>
            </button>
        `;

        document.body.appendChild(flyout);
        libraryMoreFlyout = flyout;
        btnLibraryMoreActions.classList.add("active");
        btnLibraryMoreActions.setAttribute("aria-expanded", "true");

        // Posicionamento desacoplado
        const r = btnLibraryMoreActions.getBoundingClientRect();
        flyout.style.top = `${Math.round(r.bottom + 4)}px`;
        const flyoutWidth = flyout.offsetWidth || 220;
        const left = Math.min(Math.max(8, r.left), window.innerWidth - flyoutWidth - 8);
        flyout.style.left = `${Math.round(left)}px`;

        // Eventos do campo de busca interno
        const flyoutInput = flyout.querySelector(".flyout-search-input");
        if (flyoutInput && realSearchInput) {
            flyoutInput.focus();
            flyoutInput.addEventListener("input", (e) => {
                realSearchInput.value = e.target.value;
                realSearchInput.dispatchEvent(new Event("input", { bubbles: true }));
            });
            flyoutInput.addEventListener("keydown", (e) => {
                if (e.key === "Enter") {
                    realSearchInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
                } else if (e.key === "Escape") {
                    closeLibraryMoreFlyout();
                }
            });
        }

        // Itens de ação
        flyout.addEventListener("click", (e) => {
            const chip = e.target.closest(".flyout-media-chip");
            if (chip) {
                const filterType = chip.getAttribute("data-type-filter");
                const targetRealChip = document.querySelector(`.media-type-filter-chips .chip-filter[data-type-filter="${filterType}"]`);
                if (targetRealChip) {
                    targetRealChip.click();
                }
                closeLibraryMoreFlyout();
                return;
            }

            const item = e.target.closest(".flyout-menu-item");
            if (!item) return;
            const action = item.getAttribute("data-action");
            if (action === "reload") {
                document.getElementById("btn-reload-library")?.click();
            } else if (action === "import") {
                document.getElementById("btn-add-media")?.click();
            } else if (action === "s3") {
                document.getElementById("s3-status-indicator")?.click();
            } else if (action === "studio") {
                document.getElementById("btn-maximize-library")?.click();
            } else if (action === "popout") {
                document.getElementById("btn-popout-library")?.click();
            } else if (action === "dual") {
                document.getElementById("btn-dual-popout-library")?.click();
            } else if (action === "collapse-header") {
                toggleLibraryHeader(true);
            } else if (action === "toggle-filters") {
                btnToggleFilters?.click();
            }
            closeLibraryMoreFlyout();
        });
    }

    if (btnLibraryMoreActions) {
        btnLibraryMoreActions.addEventListener("click", (e) => {
            e.stopPropagation();
            if (libraryMoreFlyout) {
                closeLibraryMoreFlyout();
            } else {
                openLibraryMoreFlyout();
            }
        });
    }

    document.addEventListener("click", (e) => {
        if (libraryMoreFlyout && !libraryMoreFlyout.contains(e.target) && e.target !== btnLibraryMoreActions && !btnLibraryMoreActions?.contains(e.target)) {
            closeLibraryMoreFlyout();
        }
    });

    document.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && libraryMoreFlyout) {
            closeLibraryMoreFlyout();
        }
    });

    window.addEventListener("resize", () => {
        if (libraryMoreFlyout) {
            closeLibraryMoreFlyout();
        }
    });

    // Linha restauradora do cabeçalho da biblioteca
    const reopenLibraryHeader = document.getElementById("reopen-library-header");
    if (reopenLibraryHeader) {
        const handleReopen = (e) => {
            e.stopPropagation();
            toggleLibraryHeader(false);
        };
        reopenLibraryHeader.addEventListener("click", handleReopen);
        reopenLibraryHeader.addEventListener("dblclick", (e) => {
            e.stopPropagation();
            e.preventDefault();
            toggleLibraryHeader(false);
        });
    }

    // Ctrl + duplo clique em espaço vazio da biblioteca para restaurar o cabeçalho se recolhido
    if (sidebarLeft) {
        sidebarLeft.addEventListener("dblclick", (e) => {
            if (e.target.closest("#library-sidebar-header, .sidebar-header")) return;
            if (e.target.closest("button, input, select, option, label, a, .tab-btn, .media-tabs, .btn-icon, .btn-toggle-sidebar, .card, .media-item, #s3-status-indicator")) return;
            if ((e.ctrlKey || e.metaKey) && sidebarLeft.classList.contains("library-header-collapsed")) {
                e.preventDefault();
                e.stopPropagation();
                window.getSelection()?.removeAllRanges();
                toggleLibraryHeader(false);
            }
        });
    }

    // Restaurar estados salvos na inicialização
    try {
        if (localStorage.getItem("capiau_library_filters_collapsed") === "true") {
            setLibraryFiltersCollapsed(true);
        }
        if (localStorage.getItem("capiau_library_header_collapsed") === "true") {
            toggleLibraryHeader(true);
        }
    } catch (e) {}

    // ── CONFIGURAÇÃO DO CABEÇALHO RETRÁTIL ──
    const appContainer = document.querySelector(".app-container");
    const btnCollapseHeader = document.getElementById("btn-collapse-header");
    const headerRestoreTrigger = document.getElementById("header-restore-trigger");

    if (btnCollapseHeader && headerRestoreTrigger && appContainer) {
        btnCollapseHeader.addEventListener("click", () => {
            appContainer.classList.add("header-collapsed");
            headerRestoreTrigger.style.display = "block";
            window.dispatchEvent(new Event("resize"));
        });

        headerRestoreTrigger.addEventListener("click", () => {
            appContainer.classList.remove("header-collapsed");
            headerRestoreTrigger.style.display = "none";
            window.dispatchEvent(new Event("resize"));
        });

        // Duplo clique no espaço vazio do cabeçalho principal recolhe o cabeçalho
        const mainHeader = document.querySelector("header.header") || document.querySelector(".header");
        if (mainHeader) {
            mainHeader.addEventListener("dblclick", (e) => {
                if (e.target.closest("button, input, select, option, label, a, #health-status-badge")) return;
                e.preventDefault();
                window.getSelection()?.removeAllRanges();
                btnCollapseHeader.click();
            });
        }

        // Previne seleção acidental de texto no chrome da aplicação em múltiplos cliques
        document.addEventListener("mousedown", (e) => {
            if (e.detail > 1) {
                if (!e.target.closest("input:not([readonly]), textarea, [contenteditable='true'], .bubble-text, .transcript-line")) {
                    e.preventDefault();
                    const sel = window.getSelection();
                    if (sel && sel.rangeCount > 0) {
                        sel.removeAllRanges();
                    }
                }
            }
        }, { capture: true });
    }

    // ── TABS NATIVAS DA ESQUERDA (BIBLIOTECA) ──
    document.querySelectorAll(".sidebar-left .tab-btn").forEach(btn => {
        btn.addEventListener("click", () => {
            const doc = btn.ownerDocument;
            const scrollContainer = doc.querySelector("#sidebar-left .sidebar-content.scrollable");
            const previousActiveBtn = doc.querySelector(".sidebar-left .tab-btn.active");
            const previousTabId = previousActiveBtn ? previousActiveBtn.dataset.tab : null;
            const newTabId = btn.dataset.tab;

            // 1. Salva a posição de rolagem da aba que está sendo deixada
            if (scrollContainer && previousTabId) {
                if (window.libraryInstance) {
                    window.libraryInstance.saveTabScrollPosition(previousTabId, scrollContainer.scrollTop);
                } else {
                    window._libraryTabScrollPositions = window._libraryTabScrollPositions || {};
                    window._libraryTabScrollPositions[previousTabId] = scrollContainer.scrollTop;
                }
            }

            doc.querySelectorAll(".sidebar-left .tab-btn").forEach(b => b.classList.remove("active"));
            doc.querySelectorAll(".sidebar-left .tab-content").forEach(c => c.classList.remove("active"));
            
            btn.classList.add("active");
            const targetContent = doc.getElementById(btn.dataset.tab);
            if (targetContent) {
                targetContent.classList.add("active");
            }

            const leftEl = doc.getElementById("sidebar-left");
            if (leftEl) {
                leftEl.setAttribute("data-active-tab", btn.dataset.tab);
            }

            // Salva no localStorage
            localStorage.setItem("active-left-tab", btn.dataset.tab);
            STATE.emit("leftTabChanged", btn.dataset.tab);

            // Mostra/esconde a barra de filtros conforme a aba ativa
            const filterBar = doc.getElementById("library-filter-bar");
            if (filterBar) {
                filterBar.style.display = (btn.dataset.tab === "tab-media") ? "" : "none";
            }

            // 2. Restaura a posição de rolagem da nova aba ativa
            if (scrollContainer) {
                if (window.libraryInstance) {
                    window.libraryInstance.restoreTabScrollPosition(newTabId, scrollContainer);
                } else {
                    const targetScroll = window._libraryTabScrollPositions?.[newTabId] || 0;
                    scrollContainer.scrollTop = targetScroll;
                    requestAnimationFrame(() => {
                        scrollContainer.scrollTop = targetScroll;
                        requestAnimationFrame(() => {
                            scrollContainer.scrollTop = targetScroll;
                        });
                    });
                }
            }
            
            // Dispatch input event to apply search filter immediately to the active tab apenas se houver texto
            const searchInput = doc.getElementById("library-search-input");
            if (searchInput && searchInput.value.trim().length > 0) {
                searchInput.dispatchEvent(new Event("input"));
            }

            window.dispatchEvent(new Event("resize"));
        });
    });

    // ── TABS NATIVAS DA DIREITA ──
    const rightTabs = document.querySelectorAll("#right-tabs .tab-btn");
    const rightContainers = {
        transcript: document.getElementById("transcript-container"),
        vision: document.getElementById("vision-container"),
        tasks: document.getElementById("tasks-container"),
        chat: document.getElementById("chat-container"),
        logs: document.getElementById("logs-container"),
        search: document.getElementById("search-container"),
        index: document.getElementById("sequence-index-container"),
        docreader: document.getElementById("doc-reader-container"),
    };

    rightTabs.forEach(btn => {
        btn.addEventListener("click", () => {
            rightTabs.forEach(b => b.classList.remove("active"));
            btn.classList.add("active");
            
            const tab = btn.dataset.rightTab;
            STATE.currentRightTab = tab;
            // Salva no localStorage
            localStorage.setItem("active-right-tab", tab);
            STATE.emit("rightTabChanged", tab);
            window.dispatchEvent(new Event("resize"));
        });
    });

    // Restaurar abas do localStorage na inicialização
    let savedLeftTab = localStorage.getItem("active-left-tab") || "tab-media";
    if (savedLeftTab === "tab-videos" || savedLeftTab === "tab-photos") {
        savedLeftTab = "tab-media";
        localStorage.setItem("active-left-tab", "tab-media");
    }
    if (sidebarLeft) {
        sidebarLeft.setAttribute("data-active-tab", savedLeftTab);
    }
    const btnLeft = document.querySelector(`.sidebar-left .tab-btn[data-tab="${savedLeftTab}"]`);
    if (btnLeft && btnLeft.style.display !== "none") btnLeft.click();

    // O ouvinte de troca de aba precisa existir ANTES de restaurar a aba salva:
    // o clique de restauração emite "rightTabChanged", e sem ouvinte o botão ficava
    // ativo enquanto o container certo continuava oculto (mostrando a Transcrição).
    STATE.on("rightTabChanged", (tab) => {
        // Aba destacada numa janela (F5a): não mexe na faixa, só traz a janela para frente.
        if (rightContainers[tab]?.dataset.dockOut) {
            window.tabPanels?.focus(tab);
            return;
        }
        // Ocultar todos os containers (menos os destacados em janelas)
        Object.values(rightContainers).forEach(c => {
            if (c && !c.dataset.dockOut) c.style.display = "none";
        });
        
        // Exibir container ativo.
        // "transcript" É flex-row (lista de falas + inspetor lado a lado) e "chat" é flex-column —
        // ambos PRECISAM de flex. Usar "block" aqui quebrava o inspetor (empurrado p/ baixo e cortado
        // pelo overflow:hidden), fazendo parecer que ele "não abre" após trocar de aba.
        const activeContainer = rightContainers[tab];
        if (activeContainer) {
            activeContainer.style.display = (tab === "chat" || tab === "transcript" || tab === "logs" || tab === "vision" || tab === "tasks" || tab === "search" || tab === "index" || tab === "docreader") ? "flex" : "block";
        }
        if (tab === "index") {
            window.SEQUENCE_INDEX?.render?.({ force: true });
        } else if (tab === "docreader") {
            window.DOC_READER?.render?.();
        }
        
        // Manter destaque no botão ativo
        rightTabs.forEach(btn => {
            if (btn.dataset.rightTab === tab) {
                btn.classList.add("active");
            } else {
                btn.classList.remove("active");
            }
        });
    });

    const savedRightTab = localStorage.getItem("active-right-tab");
    if (savedRightTab) {
        const btn = document.querySelector(`#right-tabs .tab-btn[data-right-tab="${savedRightTab}"]`);
        if (btn && btn.style.display !== "none") btn.click();
    }

    // Ocultar ou mostrar botão de visão baseado no tipo do vídeo ativo
    STATE.on("activeVideoChanged", (video) => {
        const btnTabVision = document.getElementById("btn-tab-vision");
        if (!btnTabVision) return;
        if (btnTabVision.dataset.dockOut) return; // aba Visão está numa janela destacada (F5a)

        // Verifica se a visão foi desativada explicitamente pelo usuário
        const savedVisibility = localStorage.getItem("right-tabs-visibility");
        const visibility = savedVisibility ? JSON.parse(savedVisibility) : {};
        if (visibility["vision"] === false) {
            btnTabVision.style.display = "none";
            return;
        }

        if (!video) {
            btnTabVision.style.display = "none";
            return;
        }

        if (video.video_type === "broll") {
            btnTabVision.style.display = ""; // deixa o CSS controlar o display (inline-flex)
        } else {
            btnTabVision.style.display = "none";
            if (STATE.currentRightTab === "vision") {
                STATE.currentRightTab = "transcript";
            }
        }
    });

    // ── BUSCA SEMÂNTICA EVENTOS ──
    const btnSearch = document.getElementById("btn-search");
    const searchInput = document.getElementById("semantic-search-input");
    if (btnSearch) {
        btnSearch.addEventListener("click", runSemanticSearch);
    }
    if (searchInput) {
        searchInput.addEventListener("keypress", (e) => {
            if (e.key === "Enter") runSemanticSearch();
        });
    }

    // Ouvinte de rolagem infinita na barra lateral direita e em qualquer container hospedando a busca (bandas, colunas, popout)
    const sidebarContent = document.querySelector("#sidebar-right .sidebar-content.scrollable");
    if (sidebarContent) {
        sidebarContent.addEventListener("scroll", () => handleSearchInfiniteScroll(sidebarContent));
    }
    const searchEl = document.getElementById("search-container");
    if (searchEl) {
        searchEl.addEventListener("scroll", (e) => handleSearchInfiniteScroll(e.target), true);
    }

    // Carregar projetos iniciais e exibir Welcome Hub se nenhum projeto estiver ativo ou sob requisição
    projects.loadProjectsList().then(() => {
        console.log("Projetos iniciais carregados e configurados.");
        if (STATE.currentProjectId && sequenceTabs && typeof sequenceTabs.hydrateProjectTabs === "function") {
            sequenceTabs.hydrateProjectTabs(STATE.currentProjectId);
        }
        const activeProj = localStorage.getItem("activeProjectId");
        const urlParams = new URLSearchParams(window.location.search);
        const forceWelcome = urlParams.get("welcome") === "1" || urlParams.get("hub") === "true";
        if (!activeProj || forceWelcome) {
            welcomeHub.show();
        }
    });

    const btnReopenHub = document.getElementById("btn-welcome-hub-reopen");
    if (btnReopenHub) {
        btnReopenHub.addEventListener("click", () => {
            welcomeHub.show();
        });
    }

    // -- AWS S3 Status and Backup Integration --
    const s3Indicator = document.getElementById("s3-status-indicator");
    
    async function updateS3Status() {
        if (!s3Indicator) return;
        try {
            const status = await CapIAuAPI.fetchS3Status();
            if (status.enabled) {
                if (status.cost_limit_reached) {
                    s3Indicator.style.color = "var(--color-rose)";
                    s3Indicator.title = `S3 Bloqueado: Limite Financeiro Atingido (${status.total_size_gb.toFixed(2)} GB / 150 GB)`;
                    s3Indicator.className = "btn-icon warning";
                } else {
                    s3Indicator.style.color = "var(--color-emerald)"; // Green
                    s3Indicator.title = `S3 Ativo (${status.total_size_gb.toFixed(2)} GB / 150 GB) - Clique para backup do banco de dados`;
                    s3Indicator.className = "btn-icon online";
                }
            } else {
                s3Indicator.style.color = "var(--text-muted)";
                s3Indicator.title = "S3 Inativo ou Desconfigurado no .env";
                s3Indicator.className = "btn-icon offline";
            }
        } catch (err) {
            console.error("Falha ao obter status S3:", err);
            s3Indicator.style.color = "var(--text-muted)";
            s3Indicator.title = "S3 Indisponível (Erro de Conexão)";
            s3Indicator.className = "btn-icon offline";
        }
    }

    if (s3Indicator) {
        s3Indicator.addEventListener("click", async () => {
            let status;
            try {
                status = await CapIAuAPI.fetchS3Status();
            } catch (err) {
                alert("Falha de conexão com o servidor backend.");
                return;
            }
            if (!status.enabled) {
                alert("O serviço S3 não está ativo ou não foi configurado no seu arquivo .env.");
                return;
            }
            if (status.cost_limit_reached) {
                alert(`Backup cancelado por segurança de custos! O limite de 150 GB foi atingido no bucket S3 (${status.total_size_gb.toFixed(2)} GB).`);
                return;
            }
            const ok = await showConfirmModal({
                title: "Backup Manual S3",
                message: "Deseja realizar o backup manual do banco de dados relacional (capiau.db) para o Amazon S3?",
                confirmText: "Fazer Backup",
                cancelText: "Cancelar",
                danger: false,
                target: s3Indicator
            });
            if (ok) {
                s3Indicator.style.color = "var(--accent)";
                s3Indicator.title = "Realizando backup do banco de dados...";
                try {
                    const res = await CapIAuAPI.backupDatabase();
                    alert(res.message || "Backup realizado com sucesso!");
                } catch (err) {
                    alert(`Falha ao realizar backup: ${err.message || err}`);
                } finally {
                    updateS3Status();
                }
            }
        });
    }

    // -- Autoplay event listeners on main-video --
    const mainVideoEl = document.getElementById("source-video");
    if (mainVideoEl) {
        mainVideoEl.addEventListener("timeupdate", () => {
            if (!SEARCH_STATE.autoplaySeq) return;
            if (SEARCH_STATE.playlistIndex < 0 || SEARCH_STATE.playlistIndex >= SEARCH_STATE.playlistItems.length) return;
            
            const currentItem = SEARCH_STATE.playlistItems[SEARCH_STATE.playlistIndex];
            if (!currentItem || currentItem.media_type === "photo") return;
            
            // Check if player has loaded the correct video and seeked to near start_time
            if (Math.abs(mainVideoEl.currentTime - currentItem.start_time) < 2.0) {
                SEARCH_STATE.playbackActiveItemStarted = true;
            }
            
            if (!SEARCH_STATE.playbackActiveItemStarted) return;
            
            const targetEndTime = currentItem.end_time || (currentItem.start_time + 5.0);
            if (mainVideoEl.currentTime >= targetEndTime) {
                SEARCH_STATE.playbackActiveItemStarted = false;
                console.log(`Autoplay: segment ended at ${mainVideoEl.currentTime} (target: ${targetEndTime}). Advancing.`);
                playNextSearchItem();
            }
        });

        mainVideoEl.addEventListener("ended", () => {
            if (!SEARCH_STATE.autoplaySeq) return;
            console.log("Autoplay: video ended. Advancing.");
            playNextSearchItem();
        });
    }

    // ── CONFIGURAÇÕES DA SEQUÊNCIA (FASE 2) ──
    const openSequenceSettings = () => {
        const timelineState = window.TIMELINE_STATE;
        if (!timelineState) return;

        // Deseleciona clipe para focar o inspetor na sequência global
        timelineState.selectedClipId = null;

        const interaction = window.timelineInteraction || window.panelsManager?.timelineInteraction;
        if (interaction) {
            interaction.refreshClipInspector();
        }

        // Garante que o painel Inspetor de Ajustes & Efeitos seja aberto/expandido se estiver recolhido (linha ou barra)
        if (typeof window.expandInspectorPanel === "function") {
            window.expandInspectorPanel();
        } else {
            expandSidebar("inspector");
        }
    };

    const btnSeqSettingsProgram = document.getElementById("btn-seq-settings-program");
    if (btnSeqSettingsProgram) {
        btnSeqSettingsProgram.addEventListener("click", openSequenceSettings);
    }
    const btnSeqSettingsTimeline = document.getElementById("btn-seq-settings-timeline");
    if (btnSeqSettingsTimeline) {
        btnSeqSettingsTimeline.addEventListener("click", openSequenceSettings);
    }

    // ── CONTROLE DE ZOOM DO PREVIEW (FASE 3) ──
    const previewZoomSelect = document.getElementById("program-preview-zoom");
    if (previewZoomSelect) {
        previewZoomSelect.addEventListener("change", () => {
            const val = previewZoomSelect.value;
            const parsedZoom = val === "fit" ? "fit" : parseFloat(val);
            TIMELINE_STATE.previewZoom = parsedZoom;
            if (parsedZoom === "fit") {
                TIMELINE_STATE.previewPanX = 0;
                TIMELINE_STATE.previewPanY = 0;
            }
            STATE.emit("previewZoomChanged", parsedZoom);
            triggerAutosave();
        });

        const syncSelectToZoom = (newZoom) => {
            if (newZoom === "fit" || newZoom === undefined) {
                previewZoomSelect.value = "fit";
                const customOpt = previewZoomSelect.querySelector("#program-preview-zoom-custom");
                if (customOpt) customOpt.remove();
                return;
            }

            const numZoom = Number(newZoom);
            let matchedOption = null;
            for (let i = 0; i < previewZoomSelect.options.length; i++) {
                const opt = previewZoomSelect.options[i];
                if (opt.value !== "fit" && opt.id !== "program-preview-zoom-custom") {
                    const optVal = parseFloat(opt.value);
                    if (Math.abs(optVal - numZoom) < 0.005) {
                        matchedOption = opt;
                        break;
                    }
                }
            }

            if (matchedOption) {
                previewZoomSelect.value = matchedOption.value;
                const customOpt = previewZoomSelect.querySelector("#program-preview-zoom-custom");
                if (customOpt) customOpt.remove();
            } else {
                let customOpt = previewZoomSelect.querySelector("#program-preview-zoom-custom");
                if (!customOpt) {
                    customOpt = document.createElement("option");
                    customOpt.id = "program-preview-zoom-custom";
                    previewZoomSelect.appendChild(customOpt);
                }
                const pct = Math.round(numZoom * 100);
                customOpt.value = String(numZoom);
                customOpt.textContent = `${pct}%`;
                previewZoomSelect.value = String(numZoom);
            }
        };

        STATE.on("previewZoomChanged", (newZoom) => {
            syncSelectToZoom(newZoom);
        });

        if (TIMELINE_STATE.previewZoom !== undefined) {
            syncSelectToZoom(TIMELINE_STATE.previewZoom);
        }
    }

    // Libera foco automático de sliders e botões de ação para prevenir sequestro de atalhos da timeline
    document.addEventListener("pointerup", (e) => {
        if (e.target && e.target.tagName === "INPUT" && e.target.type === "range") {
            try { e.target.blur(); } catch (_) {}
        }
    });
    document.addEventListener("click", (e) => {
        const btn = e.target && typeof e.target.closest === "function"
            ? e.target.closest("button.btn-toolbar-action, button.btn-header-flat, button.tab-btn, button.btn-player-action")
            : null;
        if (btn) {
            try { btn.blur(); } catch (_) {}
        }
    });

    // Inicializa status S3 e atualiza a cada 60 segundos
    updateS3Status();
    setInterval(updateS3Status, 60000);
});
