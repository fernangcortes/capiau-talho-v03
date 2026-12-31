// Gerenciador visual da Biblioteca de Mídias, árvore de pastas e lightbox de fotos.
import { STATE } from "./state.js";
import { CapIAuAPI, extractApiErrorDetail, formatRealignFeedback, formatDialogueAlignmentMode } from "./api.js";
import {
    aplicarRascunhoDeFala, casarRascunhosDeFala, coletarRascunhosDeFala, desfazerFala,
    falanteDoBloco, incluirFalantesNaLista, marcarFalaSalva, mudancaDaFala
} from "./rascunhosFala.js";
import { acaoDaTeclaNaFala, normalizarFala, palavrasDaFala, tempoDoCursorNaFala, tempoCurto } from "./falasInspetor.js";
import { FaceManager } from "./faces.js";
import { parseQuery, evaluateAST, getAvailableSuggestions } from "./searchParser.js";
import { KEYMAP_SERVICE } from "./keymapService.js";
import { avisoDaCopia, marcarCopiasCortadas, seloDaCopiaHtml } from "./avisoCopia.js";
import { showConfirmPopover, showConfirmModal, showPromptDialog, pedirDivisaoDeFala } from "./dialogs.js";
import { abrirPreparoDeNomes, conferirNomesAntes, textoDosNomes } from "./elencoPainel.js";

// Armazena o estado das pastas expandidas/recolhidas (persistido por projeto)
export const openFoldersSet = new Set();
let _openFoldersLoadedFor = null;
let _saveOpenFoldersTimer = null;

// Timer global para debounce de clique simples na biblioteca (evita disparar Source ao dar duplo clique)
let _librarySingleClickTimer = null;

function loadOpenFoldersState(projectId) {
    if (_openFoldersLoadedFor === projectId) return;
    _openFoldersLoadedFor = projectId;
    openFoldersSet.clear();
    try {
        const raw = JSON.parse(localStorage.getItem(`capiau_open_folders_${projectId}`) || "[]");
        if (Array.isArray(raw)) raw.forEach(pth => openFoldersSet.add(pth));
    } catch (e) {
        console.warn("Estado de pastas abertas ilegivel, comecando vazio:", e);
    }
}

/** Grava em lote: alternar pastas dispara isso a cada clique. */
function saveOpenFoldersState() {
    if (_saveOpenFoldersTimer) clearTimeout(_saveOpenFoldersTimer);
    _saveOpenFoldersTimer = setTimeout(() => {
        _saveOpenFoldersTimer = null;
        const projectId = _openFoldersLoadedFor ?? getActiveProjectId();
        try {
            localStorage.setItem(`capiau_open_folders_${projectId}`, JSON.stringify(Array.from(openFoldersSet)));
        } catch (e) {
            console.error("Erro ao salvar pastas abertas:", e);
        }
    }, 250);
}

// Preferências de exibição de títulos de clipes
if (!window.titleDisplayPreferences) {
    try {
        window.titleDisplayPreferences = JSON.parse(localStorage.getItem("titleDisplayPreferences") || "{}");
    } catch(e) {
        window.titleDisplayPreferences = {};
    }
}

// Preferências de metadados no tooltip de decupagem
if (!window.tooltipDisplayPreferences) {
    try {
        window.tooltipDisplayPreferences = JSON.parse(localStorage.getItem("tooltipDisplayPreferences") || "{}");
    } catch(e) {
        window.tooltipDisplayPreferences = {};
    }
}

export function getActiveProjectId() {
    return window.STATE?.currentProjectId || window.STATE?.currentProject?.id || Number(localStorage.getItem("activeProjectId")) || 2;
}

// ── GERADOR DE COR SÓLIDA (COLOR MATTE - TASK 18) ───────────────────
export const COLOR_MATTE_PRESETS = [
    { id: "black", label: "Preto", color: "#000000" },
    { id: "white", label: "Branco", color: "#ffffff" },
    { id: "green_chroma", label: "Verde Chroma", color: "#00ff00" },
    { id: "blue_chroma", label: "Azul Chroma", color: "#0047bb" }
];

export function createColorMatteGenerator(options = {}) {
    const color = (options.color || "#000000").toLowerCase();
    const preset = COLOR_MATTE_PRESETS.find(p => p.color.toLowerCase() === color);
    const colorName = options.color_name || (preset ? preset.label : "Cor Personalizada");
    const name = options.name || (preset ? preset.label : `Cor Sólida (${color})`);
    const duration = typeof options.duration === "number" && options.duration > 0 ? options.duration : 5.0;
    const fps = options.fps || 24;
    const virtualFolder = options.virtual_folder || options.virtualFolder || "root/Geradores";
    const blendMode = String(options.blend_mode || options.blendMode || "normal").trim().toLowerCase();

    return {
        id: options.id || ("matte_" + Date.now() + "_" + Math.random().toString(36).substr(2, 6)),
        tipo: "cor",
        kind: "color_matte",
        type: "color_matte",
        color: color,
        color_name: colorName,
        name: name,
        duration: duration,
        duration_seconds: duration,
        duration_frames: Math.round(duration * fps),
        is_matte: true,
        virtual_folder: virtualFolder,
        blend_mode: blendMode,
        blendMode: blendMode,
        created_at: new Date().toISOString()
    };
}

export function saveColorMattes(projectId, mattes) {
    if (!projectId) return;
    const key = `capiau_color_mattes_v1_${projectId}`;
    globalThis.localStorage.setItem(key, JSON.stringify(mattes));
}

export function loadColorMattes(projectId) {
    if (!projectId) return [];
    const key = `capiau_color_mattes_v1_${projectId}`;
    const raw = globalThis.localStorage.getItem(key);
    if (!raw) return [];
    try {
        return JSON.parse(raw);
    } catch {
        return [];
    }
}

export function deleteColorMatte(projectId, matteId) {
    if (!projectId || !matteId) return;
    const mattes = loadColorMattes(projectId);
    const filtered = mattes.filter(m => m.id !== matteId);
    saveColorMattes(projectId, filtered);
    if (window.libraryInstance) {
        window.libraryInstance.scheduleRenderMedia({ preserveScroll: true });
    }
}

if (typeof window !== "undefined") {
    window.COLOR_MATTE_PRESETS = COLOR_MATTE_PRESETS;
    window.createColorMatteGenerator = createColorMatteGenerator;
    window.saveColorMattes = saveColorMattes;
    window.loadColorMattes = loadColorMattes;
    window.deleteColorMatte = deleteColorMatte;
}

// ── ESTADO DOS BINS VIRTUAIS & CUSTOMIZAÇÃO DE PASTAS ───────────────
export let virtualFolderMap = {}; // itemId -> virtualFolderPath (ex: "root/Entrevistas")
export let virtualEmptyFolders = new Set(); // Set de folderPaths de subpastas vazias
export let virtualFolderColors = {}; // folderPath -> hex/css cor
export let virtualDeletedFolders = new Set(); // Set de folderPaths removidos da biblioteca
export const libraryUndoStack = []; // Pilha de histórico de ações para Ctrl+Z

export function loadVirtualFoldersState(projectId = null) {
    if (!projectId) projectId = getActiveProjectId();
    try {
        virtualFolderMap = JSON.parse(localStorage.getItem(`capiau_virtual_folders_${projectId}`) || "{}");
        virtualEmptyFolders = new Set(JSON.parse(localStorage.getItem(`capiau_empty_folders_${projectId}`) || "[]"));
        virtualFolderColors = JSON.parse(localStorage.getItem(`capiau_folder_colors_${projectId}`) || "{}");
        virtualDeletedFolders = new Set(JSON.parse(localStorage.getItem(`capiau_deleted_folders_${projectId}`) || "[]"));
    } catch (e) {
        console.error("Erro ao carregar estado de bins virtuais:", e);
    }
}

export function saveVirtualFoldersState(projectId = null) {
    if (!projectId) projectId = getActiveProjectId();
    try {
        localStorage.setItem(`capiau_virtual_folders_${projectId}`, JSON.stringify(virtualFolderMap));
        localStorage.setItem(`capiau_empty_folders_${projectId}`, JSON.stringify(Array.from(virtualEmptyFolders)));
        localStorage.setItem(`capiau_folder_colors_${projectId}`, JSON.stringify(virtualFolderColors));
        localStorage.setItem(`capiau_deleted_folders_${projectId}`, JSON.stringify(Array.from(virtualDeletedFolders)));
    } catch (e) {
        console.error("Erro ao salvar estado de bins virtuais:", e);
    }
}

// ── SUBCLIPES VIRTUAIS (TASK 10) ────────────────────────────────────
export let virtualSubclipsMap = {}; // projectId -> array de subclipes

export function loadVirtualSubclipsState(projectId = null) {
    if (!projectId) projectId = getActiveProjectId();
    try {
        const raw = localStorage.getItem(`capiau_virtual_subclips_v1_${projectId}`) || localStorage.getItem(`capiau_virtual_subclips_${projectId}`) || "[]";
        let parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) parsed = [];
        let needsResave = false;
        parsed.forEach(sub => {
            if (!sub.parent_video_id) {
                if (sub.video && sub.video.id) {
                    sub.parent_video_id = sub.video.id;
                    needsResave = true;
                } else if (sub.videoId || sub.video_id) {
                    sub.parent_video_id = sub.videoId || sub.video_id;
                    needsResave = true;
                } else if (window.STATE && Array.isArray(window.STATE.allVideos) && sub.filename) {
                    const match = window.STATE.allVideos.find(v => v.filename === sub.filename);
                    if (match) {
                        sub.parent_video_id = match.id;
                        needsResave = true;
                    }
                }
            }
            if (sub.video) {
                delete sub.video;
                needsResave = true;
            }
            if (!sub.name && sub.title) {
                sub.name = sub.title;
            }
        });
        virtualSubclipsMap[projectId] = parsed;
        if (needsResave) {
            saveVirtualSubclipsState(projectId);
        }
    } catch (e) {
        console.error("Erro ao carregar subclipes virtuais:", e);
        virtualSubclipsMap[projectId] = [];
    }
    return virtualSubclipsMap[projectId];
}

export function saveVirtualSubclipsState(projectId = null) {
    if (!projectId) projectId = getActiveProjectId();
    try {
        const list = virtualSubclipsMap[projectId] || [];
        const cleanList = list.map(sub => {
            const copy = { ...sub };
            delete copy.video;
            return copy;
        });
        localStorage.setItem(`capiau_virtual_subclips_v1_${projectId}`, JSON.stringify(cleanList));
    } catch (e) {
        console.error("Erro ao salvar subclipes virtuais:", e);
    }
}

export function getProjectSubclips(projectId = null) {
    if (!projectId) projectId = getActiveProjectId();
    if (!virtualSubclipsMap[projectId]) {
        loadVirtualSubclipsState(projectId);
    }
    const list = virtualSubclipsMap[projectId] || [];
    if (window.STATE && Array.isArray(window.STATE.allVideos) && window.STATE.allVideos.length > 0) {
        let changed = false;
        list.forEach(sub => {
            if (!sub.parent_video_id) {
                if (sub.videoId || sub.video_id) {
                    sub.parent_video_id = sub.videoId || sub.video_id;
                    changed = true;
                } else if (sub.filename) {
                    const match = window.STATE.allVideos.find(v => v.filename === sub.filename);
                    if (match) {
                        sub.parent_video_id = match.id;
                        changed = true;
                    }
                }
            }
            if (sub.video) {
                delete sub.video;
                changed = true;
            }
        });
        if (changed) saveVirtualSubclipsState(projectId);
    }
    return list;
}

export function getCandidateTitlesForSubclip(video, inSec = null, outSec = null) {
    if (!video) return [];
    const candidates = [];
    const seen = new Set();
    const add = (title, source, isDefault = false) => {
        if (!title) return;
        const clean = String(title).trim();
        if (!clean || seen.has(clean.toLowerCase())) return;
        seen.add(clean.toLowerCase());
        candidates.push({ title: clean, label: source, source, isDefault });
    };

    // 1. Título conciso da IA (3 a 6 palavras)
    if (video.title && video.title.trim()) {
        add(video.title.trim(), "IA Título Curto", true);
    }

    // 2. Título executivo contextual do CapIAu
    const friendly = typeof getFriendlyTitle === "function" ? getFriendlyTitle(video) : "";
    if (friendly && friendly !== video.filename && friendly !== video.title) {
        add(friendly, "IA Contextual", candidates.length === 0);
    }

    // 3. Trecho da fala transcrita no intervalo [inSec, outSec]
    if (typeof inSec === "number" && typeof outSec === "number" && outSec > inSec) {
        const transcript = window.STATE?.activeTranscript || [];
        if (Array.isArray(transcript) && transcript.length > 0) {
            const words = [];
            transcript.forEach(seg => {
                const segStart = seg.start ?? seg.start_time ?? 0;
                const segEnd = seg.end ?? seg.end_time ?? 0;
                if (segStart < outSec && segEnd > inSec) {
                    if (seg.words && Array.isArray(seg.words)) {
                        seg.words.forEach(w => {
                            const wStart = w.start ?? w.start_time ?? 0;
                            const wEnd = w.end ?? w.end_time ?? 0;
                            if (wStart >= inSec && wEnd <= outSec) {
                                words.push(w.word || w.text || "");
                            }
                        });
                    } else if (seg.text) {
                        words.push(seg.text);
                    }
                }
            });
            const spokenText = words.join(" ").trim();
            if (spokenText) {
                const snippet = spokenText.length > 65 ? spokenText.substring(0, 62).trim() + "..." : spokenText;
                add(`"${snippet}"`, "Fala no Trecho");
            }
        }
    }

    // 4. Resumo da IA
    if (video.summary && video.summary.trim()) {
        const cleanSumm = typeof cleanTitle === "function" ? cleanTitle(video.summary.replace(/Resumo:|Entrevista:/i, "").trim()) : video.summary.trim();
        if (cleanSumm) add(cleanSumm, "IA Resumo");
    }

    // 5. Descrição da IA
    if (video.description && video.description.trim()) {
        const cleanDesc = typeof cleanTitle === "function" ? cleanTitle(video.description.trim()) : video.description.trim();
        if (cleanDesc) add(cleanDesc, "IA Descrição");
    }

    // 6. Padrão sequencial NLE
    const baseName = (video.filename || "clip").replace(/\.[^/.]+$/, "");
    const subclips = getProjectSubclips();
    let seq = 1;
    subclips.forEach(s => {
        if (String(s.parent_video_id) === String(video.id)) seq++;
    });
    const seqStr = String(seq).padStart(2, '0');
    add(`${baseName}_sub${seqStr}`, "Padrão NLE", candidates.length === 0);

    return candidates;
}

export function createSubclip(subclipData, projectId = null) {
    if (!projectId) projectId = getActiveProjectId();
    const existing = getProjectSubclips(projectId);

    const subclipId = subclipData.id || `subclip_${Date.now()}_${Math.floor(Math.random() * 1000)}`;

    let name = (subclipData.name || subclipData.title) ? String(subclipData.name || subclipData.title).trim() : "";
    if (!name) {
        const candidates = getCandidateTitlesForSubclip(subclipData.video || subclipData, subclipData.in ?? subclipData.inSec, subclipData.out ?? subclipData.outSec);
        name = candidates[0] ? candidates[0].title : `Subclipe_${Date.now()}`;
    }

    const videoObj = subclipData.video || {};
    const fps = subclipData.fps || videoObj.fps || 24;
    const inSec = Math.max(0, Number(subclipData.in ?? subclipData.inSec ?? 0));
    const outSec = Math.max(inSec + 0.1, Number(subclipData.out ?? subclipData.outSec ?? (inSec + 1)));
    const durSec = outSec - inSec;

    let parentVidId = subclipData.parent_video_id || subclipData.videoId || subclipData.video_id || videoObj.id || null;
    if (videoObj.is_subclip && videoObj.parent_video_id) {
        parentVidId = videoObj.parent_video_id;
    }

    const subclip = {
        ...subclipData,
        id: subclipId,
        parent_video_id: parentVidId,
        name: name,
        title: name,
        filename: subclipData.filename || videoObj.filename || subclipData.parentFilename || `${name}.mp4`,
        filepath: subclipData.filepath || videoObj.filepath || "",
        video_type: subclipData.video_type || videoObj.video_type || "broll",
        is_subclip: true,
        is_virtual: true,
        in: inSec,
        out: outSec,
        duration: durSec,
        inFrame: Math.round(inSec * fps),
        outFrame: Math.round(outSec * fps),
        fps: fps,
        rotation: subclipData.rotation || videoObj.rotation || 0,
        resolution: subclipData.resolution || videoObj.resolution || "1920x1080",
        hard_boundaries: !!(subclipData.hard_boundaries ?? subclipData.hardBoundaries),
        created_at: new Date().toISOString(),
        summary: subclipData.summary || videoObj.summary || null,
        description: subclipData.description || videoObj.description || null,
        tags: subclipData.tags || videoObj.tags || null,
        virtual_folder: (subclipData.virtual_folder && subclipData.virtual_folder !== "root")
            ? subclipData.virtual_folder
            : ((window.selectedLibraryFolder && window.selectedLibraryFolder.path && window.selectedLibraryFolder.path !== "root")
                ? window.selectedLibraryFolder.path
                : (videoObj.virtual_folder && videoObj.virtual_folder !== "root" ? videoObj.virtual_folder : "root/Subclipes"))
    };

    delete subclip.video;

    virtualFolderMap[`subclip:${subclipId}`] = subclip.virtual_folder;
    saveVirtualFoldersState(projectId);

    existing.push(subclip);
    saveVirtualSubclipsState(projectId);

    if (window.STATE && Array.isArray(window.STATE.allVideos)) {
        if (!window.STATE.allVideos.some(v => String(v.id) === String(subclip.id))) {
            window.STATE.allVideos.push(subclip);
        }
    }

    if (window.STATE && typeof window.STATE.emit === "function") {
        window.STATE.emit("subclipCreated", subclip);
        window.STATE.emit("videosUpdated", window.STATE.allVideos);
    }
    if (window.libraryInstance && typeof window.libraryInstance.scheduleRenderMedia === "function") {
        window.libraryInstance.scheduleRenderMedia({ preserveScroll: true });
    }
    return subclip;
}

export function deleteSubclip(subclipId, projectId = null) {
    if (!projectId) projectId = getActiveProjectId();
    const existing = getProjectSubclips(projectId);
    const idx = existing.findIndex(s => String(s.id) === String(subclipId));
    if (idx >= 0) {
        existing.splice(idx, 1);
        saveVirtualSubclipsState(projectId);
        if (window.STATE && Array.isArray(window.STATE.allVideos)) {
            const vIdx = window.STATE.allVideos.findIndex(v => String(v.id) === String(subclipId));
            if (vIdx >= 0) window.STATE.allVideos.splice(vIdx, 1);
        }
        if (window.STATE && typeof window.STATE.emit === "function") {
            window.STATE.emit("subclipDeleted", subclipId);
            window.STATE.emit("videosUpdated", window.STATE.allVideos);
        }
        if (window.libraryInstance && typeof window.libraryInstance.scheduleRenderMedia === "function") {
            window.libraryInstance.scheduleRenderMedia({ preserveScroll: true });
        }
        return true;
    }
    return false;
}

export function renameSubclip(subclipId, newName, projectId = null) {
    if (!projectId) projectId = getActiveProjectId();
    const existing = getProjectSubclips(projectId);
    const subclip = existing.find(s => String(s.id) === String(subclipId));
    if (subclip && newName && newName.trim()) {
        subclip.name = newName.trim();
        subclip.title = subclip.name;
        saveVirtualSubclipsState(projectId);
        if (window.STATE && Array.isArray(window.STATE.allVideos)) {
            const v = window.STATE.allVideos.find(v => String(v.id) === String(subclipId));
            if (v) {
                v.name = newName.trim();
                v.title = v.name;
            }
        }
        if (window.STATE && typeof window.STATE.emit === "function") {
            window.STATE.emit("subclipRenamed", { id: subclipId, name: subclip.name });
            window.STATE.emit("videosUpdated", window.STATE.allVideos);
        }
        if (window.libraryInstance && typeof window.libraryInstance.scheduleRenderMedia === "function") {
            window.libraryInstance.scheduleRenderMedia({ preserveScroll: true });
        }
        return true;
    }
    return false;
}

// ── SMART BINS TAXONOMY & ATRIBUIÇÃO MANUAL ───────────────────────────
export const SMART_BINS_TAXONOMY = [
    { id: 'interviews', label: '🎙️ Entrevistas & Depoimentos', keywords: ['entrevista', 'depoimento', 'relato', 'declarou', 'vitoria', 'vitória', 'luciana', 'dina brandao', 'dina brandão', 'joao antonio', 'joão antonio', 'thiago moyses'], weight: 3.0 },
    { id: 'cast_characters', label: '🎭 Elenco & Personagens', keywords: ['mabel', 'yasmin', 'cobb', 'juliane', 'daniel', 'suzane', 'suzana', 'rafael', 'atriz', 'ator', 'elenco', 'personagem', 'atuação', 'atuacao', 'ensaio de cena', 'interpretação', 'interpretacao', 'figurino', 'kazak', 'casaco', 'maquiagem', 'cabelo'], weight: 2.5 },
    { id: 'action_stunts', label: '💥 Ação, Dublês & Efeitos', keywords: ['sangue', 'briga', 'luta', 'dublê', 'duble', 'queda', 'batida', 'efeitos especiais', 'correria', 'ferimento', 'ação', 'acao'], weight: 2.0 },
    { id: 'camera_cinematography', label: '🎥 Câmera, Enquadramento & Planos', keywords: ['câmera', 'camera', 'steadicam', 'gimbal', 'lente', 'drone', 'enquadramento', 'close-up', 'close', 'foco', 'pan', 'tilt', 'plano', 'cinegrafista', 'operador'], weight: 1.8 },
    { id: 'lighting_atmosphere', label: '💡 Iluminação, Luz & Atmosfera', keywords: ['iluminação', 'iluminacao', 'luz', 'luzes', 'noturna', 'noturno', 'neblina', 'fumaça', 'fumaca', 'sombra', 'flare', 'gelatina', 'refletor', 'atmosfera'], weight: 1.8 },
    { id: 'directing_dialogue', label: '🎬 Direção, Marcação & Ensaios', keywords: ['diretor', 'direção', 'direcao', 'marcação', 'marcacao', 'instruções', 'instrucoes', 'orientação', 'orientacao', 'conversa', 'diálogo', 'dialogo', 'discussão', 'discussao', 'ensaio'], weight: 1.2 },
    { id: 'sound_music', label: '🎵 Trilha Sonora & Áudio', keywords: ['trilha', 'música', 'musica', 'som', 'áudio', 'audio', 'microfone', 'lapela', 'boom', 'vinil', 'toca-discos', 'ruído', 'ruido'], weight: 2.5 },
    { id: 'set_production', label: '📦 Set de Filmagem & Bastidores', keywords: ['set', 'bastidores', 'making of', 'equipe', 'produção', 'producao', 'preparação', 'preparacao', 'preparativos', 'intervalo', 'pausa', 'almoço', 'almoco', 'técnico', 'tecnico'], weight: 0.8 },
    { id: 'other', label: '📁 Cenas & Bastidores Gerais', keywords: [], weight: 0.0 }
];

export let manualSmartBinsMap = {};

export function loadManualSmartBinsState(projectId = null) {
    if (!projectId) projectId = getActiveProjectId();
    try {
        const saved = localStorage.getItem(`capiau_manual_smart_bins_${projectId}`);
        manualSmartBinsMap = saved ? JSON.parse(saved) : {};
    } catch (e) {
        manualSmartBinsMap = {};
    }
    return manualSmartBinsMap;
}

export function saveManualSmartBinsState(projectId = null) {
    if (!projectId) projectId = getActiveProjectId();
    try {
        localStorage.setItem(`capiau_manual_smart_bins_${projectId}`, JSON.stringify(manualSmartBinsMap));
    } catch (e) {
        console.error("Erro ao salvar smart bins manuais:", e);
    }
}

export function setMediaManualSmartBin(item, binId, projectId = null) {
    if (!item) return;
    if (!projectId) projectId = getActiveProjectId();
    loadManualSmartBinsState(projectId);
    const key = mediaFolderKey(item);
    if (!binId || binId === "auto") {
        delete manualSmartBinsMap[key];
    } else {
        manualSmartBinsMap[key] = binId;
    }
    saveManualSmartBinsState(projectId);
    item.custom_smart_bin = (binId && binId !== "auto") ? binId : null;
}

export function classifyMediaSmartBin(item) {
    if (!item) return "other";
    const vtype = item.video_type || (isVideoItem(item) ? "video" : "photo");
    const category = (item.category || "").toLowerCase();

    // Supressão do prefixo de câmera/rolo MONSTRO_ para não distorcer dublê/efeitos
    let cleanFn = (item.filename || item.filepath || "").toLowerCase();
    cleanFn = cleanFn.replace(/^monstro_\d+_\d+_[a-z0-9_]+/i, "").replace(/^monstro_/i, "");

    const tText = (item.title || item.label || "").toLowerCase();
    const sText = (item.summary || item.description || "").toLowerCase();
    const fnText = cleanFn;
    let tagText = "";
    if (item.tags) {
        try {
            const parsed = typeof item.tags === "string" ? JSON.parse(item.tags) : item.tags;
            if (Array.isArray(parsed)) tagText = parsed.join(" ").toLowerCase();
            else tagText = String(item.tags).toLowerCase();
        } catch (e) {
            tagText = String(item.tags).toLowerCase();
        }
    }

    const scores = {};
    for (const b of SMART_BINS_TAXONOMY) {
        if (b.id === "other") continue;
        let sc = 0.0;
        for (const kw of b.keywords) {
            const kwLow = kw.toLowerCase();
            // Título tem maior relevância (3.0 * peso)
            if (tText.includes(kwLow)) sc += 3.0 * b.weight;
            // Tags semânticas têm alta relevância (2.5 * peso)
            if (tagText.includes(kwLow)) sc += 2.5 * b.weight;
            // Sinopse/Resumo (1.5 * peso)
            if (sText.includes(kwLow)) sc += 1.5 * b.weight;
            // Nome de arquivo limpo (1.0 * peso)
            if (fnText.includes(kwLow)) sc += 1.0 * b.weight;
        }
        if (b.id === "interviews" && (vtype === "interview" || category.includes("interview") || category === "depoimento")) {
            sc += 12.0;
        }
        scores[b.id] = sc;
    }

    let bestBin = "other";
    let maxScore = 0.0;
    for (const [bid, sc] of Object.entries(scores)) {
        if (sc > maxScore) {
            maxScore = sc;
            bestBin = bid;
        }
    }
    return bestBin;
}

export function getMediaSmartBin(item) {
    if (!item) return "other";
    if (item.kind === "color_matte" || item.is_matte || item.type === "color_matte") {
        return "generators";
    }
    const key = mediaFolderKey(item);
    if (manualSmartBinsMap[key]) {
        return manualSmartBinsMap[key];
    }
    if (item.custom_smart_bin) {
        return item.custom_smart_bin;
    }
    return classifyMediaSmartBin(item);
}

const CINEMA_KNOWN_ENTITIES = [
    'Mabel', 'Cobb', 'Yasmin', 'Juliane', 'Daniel', 'Suzane', 'Suzana',
    'Rafael', 'Vitória', 'Vitoria', 'Luciana', 'Dina Brandão', 'Dina Brandao',
    'João Antonio', 'Joao Antonio', 'Thiago Moyses', 'Jones', 'Bayard',
    'Felipe', 'Gabriel', 'Tim Martins', 'Tim', 'Bee', 'Nina', 'Emily Montenegro',
    'Julia', 'Bruno', 'Carlos', 'UnB', 'Remington', 'Ronin', 'Blackmagic',
    'Vans', 'Monstro'
];

export function extractTitleKeyword(title) {
    if (!title || typeof title !== "string") return "";
    let t = title.trim();
    if (!t) return "";

    // 1. Checa entidades de alto valor cinematográfico conhecidas
    for (const ent of CINEMA_KNOWN_ENTITIES) {
        const re = new RegExp(`\\b${ent.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')}\\b`, 'i');
        if (re.test(t)) {
            return ent;
        }
    }

    // 2. Tratamento de dois pontos (ex: "Bastidores: Atrizes e Preparação", "TRILHA: Tudo e Nada")
    if (t.includes(":")) {
        const parts = t.split(":");
        const p1 = parts.slice(1).join(":").trim();
        if (p1.length > 2) {
            t = p1;
        }
    }

    // 3. Detecção de entidades após conectores/preposições (ex: "com Mabel", "para Cobb", "de Yasmin")
    const mPrep = t.match(/\b(?:com|de|do|da|para|sobre|por|em|no|na)\s+([A-ZÀ-Ú][a-zà-ú]+(?:\s+[A-ZÀ-Ú][a-zà-ú]+)*|[A-Z]{2,}(?:\s+\d+[a-zA-Z]*)?)/);
    if (mPrep && mPrep[1]) {
        const cand = mPrep[1].trim();
        const candLow = cand.toLowerCase();
        if (cand.length > 2 && !['equipe', 'atriz', 'ator', 'cena', 'set', 'luz', 'camera', 'câmera'].includes(candLow)) {
            return cand;
        }
    }

    // 4. Entidade capitalizada no início da frase que não seja stopword
    const mStart = t.match(/^([A-ZÀ-Ú][a-zà-ú]+(?:\s+[A-ZÀ-Ú][a-zà-ú]+)*|[A-Z]{2,})/);
    if (mStart && mStart[1]) {
        const cand = mStart[1].trim();
        const candLow = cand.toLowerCase();
        if (cand.length > 2 && !['equipe', 'atriz', 'ator', 'cena', 'cenas', 'set', 'luz', 'luzes', 'bastidores', 'preparação', 'preparativos', 'ajuste', 'ajustes', 'gravação', 'ensaio', 'ensaios', 'entrevista', 'depoimento', 'detalhe', 'detalhes', 'visão', 'registro', 'conversa', 'discussão', 'revisão', 'análise', 'aplicação', 'configuração', 'trabalho', 'edição', 'filmagem', 'operação', 'interação'].includes(candLow)) {
            return cand;
        }
    }

    // 5. Decapagem de prefixos operacionais repetitivos de cinema
    let clean = t.replace(/^(?:equipe|preparação|preparativos|ajuste|ajustes|cena|cenas|gravação|gravacao|ensaio|ensaios|entrevista|entrevistas|depoimento|depoimentos|teste|testes|bastidores|making\s+of|diretor|diretora|direção|direcao|cinegrafista|operador|operadores|operação|operacao|detalhe|detalhes|visão|visao|vistas|registro|registros|conversa|discussão|discussao|revisão|revisao|análise|analise|aplicação|aplicacao|configuração|configuracao|trabalho|edição|edicao|filmagem|inspeção|inspecao|discutindo|interação|interações|dinâmica)\b[\s:]*/i, "").trim();
    clean = clean.replace(/^(?:de|do|da|dos|das|com|em|no|na|nos|nas|para|por|sobre|ao|à|aos|às|e|um|uma|uns|umas)\s+/i, "").trim();

    const words = clean.split(/\s+/).filter(Boolean);
    if (words.length > 0) {
        const firstTwo = words.slice(0, 2).map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(" ");
        return firstTwo;
    }

    return t.slice(0, 24).trim();
}

export function getMediaKeyword(item) {
    if (!item) return "";
    if (item.primary_keyword && typeof item.primary_keyword === "string" && item.primary_keyword.trim()) {
        return item.primary_keyword.trim();
    }
    const raw = item.title || item.label || item.filename || "";
    return extractTitleKeyword(raw);
}
export function getMediaShotScale(item) {
    if (!item) return "outros";
    if (item.shot_scale) {
        const s = String(item.shot_scale).toLowerCase().trim();
        if (s) return s;
    }
    if (item.crucial_moments && Array.isArray(item.crucial_moments)) {
        for (const cm of item.crucial_moments) {
            if (cm && cm.shot_scale) return String(cm.shot_scale).toLowerCase().trim();
        }
    }
    const tags = Array.isArray(item.tags) ? item.tags : (typeof item.tags === "string" ? [item.tags] : []);
    const tagStr = tags.join(" ").toLowerCase();
    if (tagStr.includes("close") || tagStr.includes("rosto") || tagStr.includes("face")) return "close";
    if (tagStr.includes("plano geral") || tagStr.includes("wide") || tagStr.includes("paisagem") || tagStr.includes("ambiente")) return "plano_geral";
    if (tagStr.includes("detalhe") || tagStr.includes("macro") || tagStr.includes("objeto")) return "detalhe";
    if (tagStr.includes("plano medio") || tagStr.includes("médio") || tagStr.includes("cintura")) return "plano_medio";
    if (tagStr.includes("aereo") || tagStr.includes("aéreo") || tagStr.includes("drone") || tagStr.includes("plonge") || tagStr.includes("plongée")) return "aereo";
    return "outros";
}

export function getMediaSpeaker(item) {
    if (!item) return "Outros / Sem Pessoa";
    if (item.speaker && typeof item.speaker === "string" && item.speaker.trim()) {
        return item.speaker.trim();
    }
    if (item.speakers) {
        const spks = Array.isArray(item.speakers) ? item.speakers : [item.speakers];
        const valid = spks.filter(s => s && typeof s === "string" && s.trim());
        if (valid.length > 0) return valid[0].trim();
    }
    if (item.pessoas) {
        try {
            const p = typeof item.pessoas === "string" ? JSON.parse(item.pessoas) : item.pessoas;
            if (Array.isArray(p) && p.length > 0 && p[0]) return String(p[0]).trim();
        } catch (_) {}
    }
    if (item.video_type === "interview") return "Entrevistado (Fala)";
    return "Outros / Sem Pessoa";
}

window.getMediaShotScale = getMediaShotScale;
window.getMediaSpeaker = getMediaSpeaker;
window.extractTitleKeyword = extractTitleKeyword;
window.getMediaKeyword = getMediaKeyword;
window.classifyMediaSmartBin = classifyMediaSmartBin;
window.getMediaSmartBin = getMediaSmartBin;
window.setMediaManualSmartBin = setMediaManualSmartBin;
window.SMART_BINS_TAXONOMY = SMART_BINS_TAXONOMY;

/**
 * Uma pasta removida leva junto tudo que esta abaixo dela. Antes so o caminho
 * exato era testado: ao excluir "root/D:", o bin filho "root/D:/makinof-monstro"
 * recriava o "D:" como no intermediario e a pasta reaparecia.
 */
export function isPathDeleted(path) {
    if (!path || virtualDeletedFolders.size === 0) return false;
    if (virtualDeletedFolders.has(path)) return true;
    for (const deleted of virtualDeletedFolders) {
        if (path.startsWith(deleted + "/")) return true;
    }
    return false;
}

export function handleLibraryUndo() {
    if (libraryUndoStack.length === 0) return false;
    const action = libraryUndoStack.pop();
    const projectId = getActiveProjectId();

    if (action.type === "delete_folder") {
        virtualDeletedFolders = action.previousDeletedFolders;
        virtualEmptyFolders = action.previousEmptyFolders;
        virtualFolderMap = action.previousFolderMap;
        virtualFolderColors = action.previousFolderColors;
        saveVirtualFoldersState(projectId);

        // Recria no banco os bins que a exclusão apagou. As mídias que estavam
        // dentro foram movidas para a pasta-mãe e continuam lá.
        const recriar = async () => {
            for (const b of (action.binsRemovidos || [])) {
                try {
                    await CapIAuAPI.createProjectBin(projectId, b.name, b.path, b.parent_path, b.color);
                } catch (err) {
                    console.error("Falha ao restaurar o bin " + b.path + ":", err);
                }
            }
            if (window.libraryInstance) await window.libraryInstance.reloadData();
        };
        recriar();

        if (typeof window.showToast === "function") {
            window.showToast(`Pasta "${action.folderName}" restaurada à biblioteca!`, "success");
        }
        return true;
    }
    return false;
}
window.handleLibraryUndo = handleLibraryUndo;

export function isAnyModalOpen(targetDoc = null) {
    const docs = targetDoc ? [targetDoc] : [document];
    if (!targetDoc && window.popoutWindows) {
        for (const name in window.popoutWindows) {
            const win = window.popoutWindows[name];
            if (win && !win.closed && win.document && !docs.includes(win.document)) {
                docs.push(win.document);
            }
        }
    }
    for (const doc of docs) {
        if (!doc) continue;
        const candidateModals = doc.querySelectorAll(`
            .modal-overlay,
            #modal-timeline-help,
            #modal-edit-marker,
            #timeline-alternatives-popup,
            #timeline-alternatives-backdrop,
            .face-inspector-overlay,
            #face-inspector-overlay,
            dialog[open],
            .nle-confirm-popover,
            .nle-dialog-overlay
        `);
        for (let i = 0; i < candidateModals.length; i++) {
            const el = candidateModals[i];
            if (el.classList.contains("active") || el.classList.contains("visible")) return true;
            const inlineDisplay = el.style.display;
            if (inlineDisplay && inlineDisplay !== "none") return true;
            try {
                const win = doc.defaultView || window;
                const style = win.getComputedStyle(el);
                if (style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0") {
                    return true;
                }
            } catch (_) {}
        }
    }
    if (window.FaceManager && window.FaceManager.inspectorCard) {
        return true;
    }
    return false;
}
if (typeof window !== "undefined") {
    window.isAnyModalOpen = isAnyModalOpen;
}

export function cleanTitle(text) {
    if (!text) return "";
    let clean = text.trim();
    
    // Lista de prefixos/introduções comuns gerados por IA para remover
    const prefixos = [
        // Frases longas de abertura descritiva
        /^(este\s+clipe\s+oferece\s+uma\s+visão\s+detalhada\s+(do|da|de|dos|das)?|oferece\s+uma\s+visão\s+detalhada\s+(do|da|de|dos|das)?|este\s+clipe\s+oferece|este\s+clipe|visão\s+detalhada\s+(do|da|de)?)\s*/i,
        /^(que\s+captura\s+o\s+ambiente\s+de\s+produção\s+nos\s+bastidores|que\s+captura\s+o\s+ambiente\s+de\s+produção|que\s+captura\s+o\s+ambiente|que\s+captura|que\s+mostra|que\s+destaca)\s*/i,
        /^(técnica\s+valiosa\s+para\s+edição,\s*mostrando\s+(o|a|os|as)?|técnica\s+valiosa\s+para\s+edição|técnica\s+valiosa)\s*/i,
        /^(visual\s+abstrato\s+útil\s+para\s+transições\s+ou\s+como\s+plano|visual\s+abstrato\s+útil\s+para\s+transições|visual\s+abstrato\s+útil|visual\s+abstrato)\s*/i,
        /^(documentar\s+a\s+dinâmica\s+entre|documentar\s+a|documentar\s+o|documentar)\s*/i,
        // Adjetivos ou qualificadores complexos iniciais
        /^(valiosa|valioso|útil|importante|versátil|interessante|dinâmica|dinâmico|visualmente\s+rica|visualmente\s+rico|intimista\s+e\s+tranquila|intimista\s+e\s+tranquilo|rica\s+e\s+diversificada|rico\s+e\s+diversificado|excelente|ótima|ótimo)\s*(para\s+mostrar|para\s+documentários|para\s+transições|para|que\s+capture|que\s+destaca|que\s+mostra|que)?\s*/i,
        // Nomes de tipo de clipe e conectivos
        /^(sequência\s+íntima\s+e\s+esteticamente\s+rica\s+que\s+captura|sequência\s+útil\s+para|sequência|clipe|material|trecho|registro|vídeo|cena|aéreos|detalhes|imagens|take|plano|gravação)\s*(que\s+destacam|que\s+mostram|que\s+captura|de\s+bastidores|útil|valioso|importante|interessante|para|mostrando|de|com|do|da|em)?\s*/i,
        // Verbos de ação no infinitivo/gerúndio no início
        /^(mostrar|exibir|capturar|apresentar|destacar|revelar|retratar|registrar|focar\s+em|focar|trazer|capturando|mostrando|registrando|focando|apresentando|destacando|revelando|retratando)\s+(a|o|os|as|um|uma)?\s*/i,
        // Conectivos iniciais de "A.", "O.", "A", "O", "Uma", "Um"
        /^(a\.|o\.|um\.|uma\.|a\s+|o\s+|um\s+|uma\s+)/i
    ];
    
    let changed = true;
    while (changed) {
        changed = false;
        for (const regex of prefixos) {
            const newClean = clean.replace(regex, "").trim();
            if (newClean !== clean) {
                clean = newClean;
                changed = true;
            }
        }
    }
    
    // Remove pontuações/vírgulas órfãs no início
    clean = clean.replace(/^[\s,\.\-]+/, "").trim();
    
    // Capitaliza primeira letra
    if (clean) {
        clean = clean.charAt(0).toUpperCase() + clean.slice(1);
    }
    
    return clean;
}

// Taxonomia de triagem (docs/planos/REVISAO_CATEGORIAS.md): mesmas chaves de
// TRIAGE_CATEGORIES no backend. "Fora do projeto" é uma marca à parte, não categoria.
export const CATEGORY_LABELS = {
    cena: "Cena",
    bastidor: "Bastidor",
    depoimento: "Depoimento",
    convivio: "Convívio",
    evento: "Evento",
    teste: "Teste",
    documento: "Documento",
    terceiros: "Terceiros"
};

export function getFriendlyTitle(v) {
    // Se o usuário optou por forçar nome do arquivo real para este clipe
    const forceRealFilename = window.titleDisplayPreferences && window.titleDisplayPreferences[v.id] === "filename";
    if (forceRealFilename) return v.filename;

    // Título curto gerado pela triagem/sumário da IA tem prioridade
    if (v.title && v.title.trim()) return v.title.trim();

    if (v.video_type === "interview") {
        let name = "";
        if (v.description && v.description.includes("Entrevista com")) {
            const match = v.description.match(/Entrevista com\s+([^,\-\n]+)/i);
            if (match) name = match[1].trim();
        }
        if (!name && v.summary) {
            const match = v.summary.match(/Entrevistado:\s*([^,\-\n\.]+)/i);
            if (match) name = match[1].trim();
        }
        if (!name && v.tags) {
            try {
                const parsed = typeof v.tags === "string" ? JSON.parse(v.tags) : v.tags;
                const speakerTag = parsed.find(t => t.startsWith("Speaker:") || t.startsWith("Person:"));
                if (speakerTag) name = speakerTag.split(":")[1].trim();
            } catch(e) {}
        }
        if (!name) name = "Entrevista";

        let speech = "";
        if (v.summary) {
            speech = v.summary.replace(/Resumo:|Entrevista:/i, "").trim();
        } else if (v.description) {
            speech = v.description.trim();
        }
        
        speech = cleanTitle(speech);
        
        if (speech) {
            return `${name} - "${speech}"`;
        }
        return `${name} (${v.filename})`;
    } else if (v.video_type === "broll") {
        let desc = v.summary || v.description;
        desc = cleanTitle(desc);
        if (desc) {
            return desc;
        }
        return `Bastidores - ${v.filename}`;
    }
    return v.filename;
}

export function buildMediaTooltip(item, kind = "video", forceRealFilename = false) {
    if (!item) return "Sem decupagem";
    const prefs = window.tooltipDisplayPreferences || {};
    const friendly = getFriendlyTitle(item);
    const filename = item.filename || "";
    const filepath = item.filepath || "";
    const desc = (item.description || item.summary || "").trim();
    
    let parts = [];
    
    // 1. Título principal no topo
    const mainTitle = forceRealFilename ? filename : (friendly || filename);
    if (mainTitle) parts.push(mainTitle);

    // 2. Caminho real no disco (opcional — o tooltip vai para o atributo
    //    data-tooltip de cada card, entao tudo aqui pesa na arvore inteira)
    if (prefs.filepath !== false && filepath) {
        parts.push(`📁 Disco: ${filepath}`);
    }
    
    // 3. Metadados opcionais configuráveis
    let metaItems = [];
    
    if (prefs.category !== false && item.category) {
        const catLabel = CATEGORY_LABELS[item.category] || item.category;
        metaItems.push(`Categoria: ${catLabel}`);
    }

    if (prefs.recordedAt !== false && item.recorded_at) {
        metaItems.push(`Data do original: ${item.recorded_at}`);
    }

    if (item.virtual_folder && item.virtual_folder !== "root") {
        metaItems.push(`Bin: ${item.virtual_folder.replace(/^root\/?/, "")}`);
    }
    
    if (prefs.duration !== false && item.duration) {
        metaItems.push(`Duração: ${formatTimecode(item.duration).substring(3, 11)}`);
    }
    
    if (prefs.speaker !== false && kind === "video") {
        let speaker = "";
        if (item.summary) {
            const m = item.summary.match(/Entrevistado:\s*([^,\-\n\.]+)/i);
            if (m) speaker = m[1].trim();
        }
        if (!speaker && item.description && item.description.includes("Entrevista com")) {
            const m = item.description.match(/Entrevista com\s+([^,\-\n]+)/i);
            if (m) speaker = m[1].trim();
        }
        if (!speaker && item.tags) {
            try {
                const parsed = typeof item.tags === "string" ? JSON.parse(item.tags) : item.tags;
                if (Array.isArray(parsed)) {
                    const sTag = parsed.find(t => t.startsWith("Speaker:") || t.startsWith("Person:"));
                    if (sTag) speaker = sTag.split(":")[1].trim();
                }
            } catch(e) {}
        }
        if (speaker) {
            metaItems.push(`Falante: ${speaker}`);
        }
    }
    
    if (prefs.tags !== false && item.tags) {
        try {
            const parsed = typeof item.tags === "string" ? JSON.parse(item.tags) : item.tags;
            if (Array.isArray(parsed) && parsed.length > 0) {
                const tagList = parsed.filter(t => !t.startsWith("Speaker:") && !t.startsWith("Person:"));
                if (tagList.length > 0) {
                    metaItems.push(`Tags: ${tagList.slice(0, 6).join(", ")}`);
                }
            }
        } catch(e) {}
    }
    
    if (metaItems.length > 0) {
        parts.push(metaItems.join(" • "));
    }
    
    // 4. Sinopse / Descrição da decupagem
    if (desc) {
        if (desc !== mainTitle && !desc.startsWith(mainTitle)) {
            parts.push(desc);
        }
    }
    
    parts.push("⚡ 2x Clique: Final | Shift: Na agulha | Ctrl: 1º Gap | Alt: Empurrar");

    if (parts.length === 0) return "Sem decupagem";
    return parts.join("\n\n");
}

export function escapeHtml(str) {
    if (!str) return "";
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}

export function getEstimatedCardHeight(numericVal) {
    if (numericVal < 55) return 30;
    if (numericVal < 90) return Math.max(Math.round(numericVal * 9 / 16) + 12, 58);
    if (numericVal < 140) return Math.max(Math.round(numericVal * 9 / 16) + 32, 100);
    if (numericVal < 210) return Math.max(Math.round(numericVal * 9 / 16) + 48, 145);
    return Math.max(Math.round(numericVal * 9 / 16) + 65, 205);
}

export function updateZoomTier(listEl, zoomVal) {
    if (!listEl) return;
    listEl.classList.remove("zoom-xs", "zoom-sm", "zoom-md", "zoom-lg", "zoom-xl");
    if (zoomVal < 55) {
        listEl.classList.add("zoom-xs");
    } else if (zoomVal < 90) {
        listEl.classList.add("zoom-sm");
    } else if (zoomVal < 140) {
        listEl.classList.add("zoom-md");
    } else if (zoomVal < 210) {
        listEl.classList.add("zoom-lg");
    } else {
        listEl.classList.add("zoom-xl");
    }
    const cardEst = getEstimatedCardHeight(zoomVal);
    const gridEst = Math.round(zoomVal * 9 / 16) + 45;
    listEl.style.setProperty("--card-estimated-height", `${cardEst}px`);
    listEl.style.setProperty("--grid-card-estimated-height", `${gridEst}px`);
}

export function getAllLibraryDocuments() {
    const docs = [document];
    if (window.popoutWindows) {
        for (const name in window.popoutWindows) {
            const win = window.popoutWindows[name];
            if (win && !win.closed && win.document) {
                if (!docs.includes(win.document)) {
                    docs.push(win.document);
                }
            }
        }
    }
    return docs;
}
window.getAllLibraryDocuments = getAllLibraryDocuments;

export function getAllMediaLists() {
    const listSet = new Set();
    getAllLibraryDocuments().forEach(doc => {
        try {
            const elements = doc.querySelectorAll("#media-tree-list, #video-list, #photo-list, .library-tree-list");
            elements.forEach(el => listSet.add(el));
        } catch (e) {}
    });
    if (window.libraryInstance?.mediaTreeListEl && !listSet.has(window.libraryInstance.mediaTreeListEl)) {
        listSet.add(window.libraryInstance.mediaTreeListEl);
    }
    return Array.from(listSet);
}

export function getMediaRichContent(item, kind = "video", currentTitle = "") {
    if (!item) return { descHtml: "", speakerHtml: "", tagsHtml: "" };

    // Só gera o que o modo/preferência atual mostra (ver refreshRenderContext)
    const wantTags = renderCtx.showTagChips !== false;
    const wantDesc = renderCtx.showDesc !== false;

    // 1. Descrição / Sinopse
    const desc = (item.description || item.summary || item.caption || "").trim();
    const showDesc = wantDesc && desc && desc !== currentTitle && !desc.startsWith(currentTitle);
    const descHtml = showDesc ? `<div class="media-desc-text" title="${escapeHtml(desc)}">${escapeHtml(desc)}</div>` : "";

    // 2. Falante / Personagem (para vídeos)
    let speaker = "";
    if (kind === "video" && wantTags) {
        if (item.summary) {
            const m = item.summary.match(/Entrevistado:\s*([^,\-\n\.]+)/i);
            if (m) speaker = m[1].trim();
        }
        if (!speaker && item.description && item.description.includes("Entrevista com")) {
            const m = item.description.match(/Entrevista com\s+([^,\-\n]+)/i);
            if (m) speaker = m[1].trim();
        }
        if (!speaker && item.tags) {
            try {
                const parsed = typeof item.tags === "string" ? JSON.parse(item.tags) : item.tags;
                if (Array.isArray(parsed)) {
                    const sTag = parsed.find(t => t.startsWith("Speaker:") || t.startsWith("Person:"));
                    if (sTag) speaker = sTag.split(":")[1].trim();
                }
            } catch(e) {}
        }
    }
    const speakerHtml = speaker ? `<span class="badge-speaker" data-tooltip="Falante: ${escapeHtml(speaker)}"><i class="fa-solid fa-user-tie"></i> ${escapeHtml(speaker)}</span>` : "";

    // 3. Tags Chips
    let tagsHtml = "";
    if (wantTags && item.tags) {
        try {
            const parsed = typeof item.tags === "string" ? JSON.parse(item.tags) : item.tags;
            if (Array.isArray(parsed) && parsed.length > 0) {
                const chips = parsed
                    .filter(t => !speaker || !t.toLowerCase().includes(speaker.toLowerCase()))
                    .slice(0, 8)
                    .map(t => {
                        const isPerson = t.startsWith("Speaker:") || t.startsWith("Person:");
                        const tagLabel = isPerson ? t.split(":")[1].trim() : t;
                        const icon = isPerson ? '<i class="fa-solid fa-user" style="font-size:var(--fs-8);"></i> ' : '';
                        return `<span class="media-tag-chip ${isPerson ? 'person' : ''}">${icon}${escapeHtml(tagLabel)}</span>`;
                    });
                if (chips.length > 0) {
                    tagsHtml = `<div class="media-tags-row">${chips.join("")}</div>`;
                }
            }
        } catch(e) {}
    }

    return { descHtml, speakerHtml, tagsHtml };
}

/**
 * Inicia a edição de título inline no card de mídia (in-loco).
 * Transforma temporariamente o span .clip-title-text em um input focado,
 * permitindo salvar via Enter ou cancelar via Esc/blur, sem poluir o DOM com tooltips nativas.
 */
export function startInlineTitleEditing(cardEl, item, kind = "video") {
    if (!cardEl) return;
    const h4 = cardEl.querySelector("h4");
    const titleSpan = cardEl.querySelector(".clip-title-text");
    if (!h4 || !titleSpan) return;

    // Se já estiver em modo de edição, apenas dá foco
    const existingInput = h4.querySelector(".nle-inline-rename-input");
    if (existingInput) {
        existingInput.focus();
        existingInput.select();
        return;
    }

    // Salva o tooltip original e remove temporariamente para não abrir tooltip flutuante ao digitar
    const savedTooltip = h4.getAttribute("data-tooltip") || "";
    h4.removeAttribute("data-tooltip");
    const globalTooltip = h4.ownerDocument.getElementById("global-tooltip");
    if (globalTooltip) {
        globalTooltip.style.display = "none";
    }

    const currentDisplayTitle = titleSpan.textContent.trim();
    const originalSpanDisplay = titleSpan.style.display;
    titleSpan.style.display = "none";

    const input = document.createElement("input");
    input.type = "text";
    input.className = "nle-inline-rename-input";
    input.value = item.title || currentDisplayTitle;
    input.setAttribute("autocomplete", "off");
    input.setAttribute("spellcheck", "false");

    h4.appendChild(input);
    input.focus();
    input.select();

    let isDone = false;

    const cleanupAndRestore = (newTitleToDisplay) => {
        if (isDone) return;
        isDone = true;
        input.remove();
        titleSpan.style.display = originalSpanDisplay || "";
        if (newTitleToDisplay !== undefined) {
            titleSpan.textContent = newTitleToDisplay;
        }
        // Restaura tooltip rica atualizada
        const forceRealFilename = window.titleDisplayPreferences && window.titleDisplayPreferences[item.id] === "filename";
        const updatedTooltip = buildMediaTooltip(item, kind, forceRealFilename);
        h4.setAttribute("data-tooltip", updatedTooltip);
    };

    const saveTitle = async () => {
        const newTitle = input.value.trim();
        if (isDone) return;

        if (!newTitle || newTitle === item.title) {
            cleanupAndRestore(titleSpan.textContent);
            return;
        }

        try {
            input.disabled = true;
            input.style.opacity = "0.7";
            if (kind === "video") {
                await CapIAuAPI.updateVideoTitle(item.id, newTitle);
                item.title = newTitle;
                const inList = (STATE.allVideos || []).find(v => v.id === item.id);
                if (inList) inList.title = newTitle;
                if (STATE.activeVideo && STATE.activeVideo.id === item.id) {
                    STATE.activeVideo.title = newTitle;
                }
            } else {
                await CapIAuAPI.updatePhotoTitle(item.id, newTitle);
                item.title = newTitle;
                const inList = (STATE.allPhotos || []).find(p => p.id === item.id);
                if (inList) inList.title = newTitle;
                if (STATE.activePhoto && STATE.activePhoto.id === item.id) {
                    STATE.activePhoto.title = newTitle;
                }
            }
            cleanupAndRestore(newTitle);
            if (typeof window.showToast === "function") {
                window.showToast("Título atualizado com sucesso!", "success");
            }
        } catch (err) {
            console.error("Erro ao atualizar título:", err);
            if (typeof window.showToast === "function") {
                window.showToast("Erro ao salvar título: " + err.message, "error");
            } else {
                alert("Erro ao salvar título: " + err.message);
            }
            cleanupAndRestore(currentDisplayTitle);
        }
    };

    input.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if (e.key === "Enter") {
            e.preventDefault();
            saveTitle();
        } else if (e.key === "Escape") {
            e.preventDefault();
            cleanupAndRestore(titleSpan.textContent);
        }
    });

    input.addEventListener("click", (e) => e.stopPropagation());
    input.addEventListener("dblclick", (e) => e.stopPropagation());
    input.addEventListener("contextmenu", (e) => e.stopPropagation());

    input.addEventListener("blur", () => {
        if (!isDone) {
            saveTitle();
        }
    });
}
window.startInlineTitleEditing = startInlineTitleEditing;

/**
 * Exibe o Super-Menu de Contexto para cards de mídia (vídeo ou foto)
 * acionado pelo clique com o botão direito (contextmenu).
 */
export function showMediaContextMenu(e, item, kind, cardEl) {
    e.preventDefault();
    e.stopPropagation();

    const targetDoc = cardEl?.ownerDocument || document;
    const targetWin = targetDoc.defaultView || window;

    // Fecha qualquer menu de contexto aberto anteriormente e oculta tooltips de rolagem
    const oldMenus = targetDoc.querySelectorAll(".custom-context-menu");
    oldMenus.forEach(m => m.remove());

    const scrollTooltip = targetDoc.getElementById("library-scroll-index-tooltip");
    if (scrollTooltip) {
        scrollTooltip.classList.remove("visible", "expanded");
    }
    if (window.libraryScrollIndex) {
        window.libraryScrollIndex.hide();
    }

    const menu = targetDoc.createElement("div");
    menu.id = "custom-media-context-menu";
    menu.className = "custom-context-menu media-context-menu";

    const isVideo = kind === "video";
    const forceRealFilename = window.titleDisplayPreferences && window.titleDisplayPreferences[item.id] === "filename";

    // Item: Abrir no Player / Lightbox
    const openItem = document.createElement("div");
    openItem.className = "menu-item";
    openItem.innerHTML = `<i class="fa-solid ${isVideo ? 'fa-play' : 'fa-expand'}"></i><span class="menu-item-text">${isVideo ? 'Abrir no Monitor Source' : 'Abrir no Visualizador (Lightbox)'}</span>`;
    openItem.addEventListener("click", () => {
        menu.remove();
        if (isVideo) {
            STATE.activeVideo = item;
            window.activeFocusedPlayer = "source";
        } else {
            if (STATE.openPhotosInPlayer) {
                STATE.activePhoto = item;
            } else {
                const lib = window.libraryInstance || window.panelsManager?.library;
                STATE.currentPhotoList = STATE.allPhotos || [item];
                STATE.currentPhotoIndex = (STATE.currentPhotoList).indexOf(item);
                if (lib && typeof lib.openLightbox === 'function') {
                    lib.openLightbox(item);
                }
            }
        }
    });
    menu.appendChild(openItem);

    // Se for subclipe: ação de localizar mestre original
    if (item.is_subclip && item.parent_video_id) {
        const findMasterItem = document.createElement("div");
        findMasterItem.className = "menu-item";
        findMasterItem.innerHTML = `<i class="fa-solid fa-crosshairs" style="color: var(--color-violet);"></i><span class="menu-item-text">Localizar Mestre na Biblioteca</span>`;
        findMasterItem.addEventListener("click", () => {
            menu.remove();
            if (window.libraryInstance && typeof window.libraryInstance.revealAndPulseMedia === "function") {
                window.libraryInstance.revealAndPulseMedia(item.parent_video_id);
            }
        });
        menu.appendChild(findMasterItem);
    } else if (!item.is_subclip && isVideo) {
        const makeSubclipItem = document.createElement("div");
        makeSubclipItem.className = "menu-item";
        makeSubclipItem.innerHTML = `<i class="fa-solid fa-scissors" style="color: #c084fc;"></i><span class="menu-item-text">Criar Subclipe a partir de [IN-OUT]</span><span class="menu-item-shortcut">Ctrl+U</span>`;
        makeSubclipItem.addEventListener("click", () => {
            menu.remove();
            if (STATE.activeVideo?.id !== item.id) {
                STATE.activeVideo = item;
                window.activeFocusedPlayer = "source";
            }
            if (window.PLAYER_CONTROLLER?.sourcePlayer) {
                window.PLAYER_CONTROLLER.sourcePlayer.openCreateSubclipModal();
            }
        });
        menu.appendChild(makeSubclipItem);
    }

    // Helper para extrair In/Out e executar a inserção
    const runMediaInsert = (mode) => {
        let inTime = 0.0;
        let outTime = isVideo ? (item.duration || 5.0) : 5.0;
        if (item.is_subclip) {
            inTime = (item.in !== undefined && item.in !== null) ? Number(item.in) : 0.0;
            outTime = (item.out !== undefined && item.out !== null) ? Number(item.out) : (item.duration || 5.0);
        } else {
            const savedMarkers = (STATE && typeof STATE.getMediaMarkers === "function") ? STATE.getMediaMarkers(item.id) : null;
            if (savedMarkers && savedMarkers.in !== null && savedMarkers.in !== undefined) {
                inTime = savedMarkers.in;
            } else if (isVideo && STATE.activeVideo && STATE.activeVideo.id === item.id && STATE.markerIn !== null && STATE.markerIn !== undefined) {
                inTime = STATE.markerIn;
            }
            if (savedMarkers && savedMarkers.out !== null && savedMarkers.out !== undefined && savedMarkers.out > inTime) {
                outTime = savedMarkers.out;
            } else if (isVideo && STATE.activeVideo && STATE.activeVideo.id === item.id && STATE.markerOut !== null && STATE.markerOut !== undefined && STATE.markerOut > inTime) {
                outTime = STATE.markerOut;
            }
        }
        if (window.TIMELINE_STATE && typeof window.TIMELINE_STATE.insertMedia === "function") {
            window.TIMELINE_STATE.insertMedia({
                type: isVideo ? "video" : "photo",
                id: item.parent_video_id || item.id,
                inSec: inTime,
                outSec: outTime,
                mode: mode,
                is_subclip: !!item.is_subclip,
                subclip_id: item.is_subclip ? item.id : null,
                parent_video_id: item.parent_video_id || null,
                name: item.title || item.name,
                hard_boundaries: !!item.hard_boundaries
            });
        }
    };

    // Submenu: Adicionar à Timeline (com todas as formas de ingestão)
    const addTlMenuItem = document.createElement("div");
    addTlMenuItem.className = "menu-item menu-item-has-submenu";
    addTlMenuItem.innerHTML = `
        <i class="fa-solid fa-plus" style="color:var(--accent);"></i>
        <span class="menu-item-text" style="font-weight:600;">Adicionar à Timeline</span>
        <i class="fa-solid fa-chevron-right menu-item-chevron"></i>
        <div class="menu-submenu" style="min-width: 290px;"></div>
    `;
    const addTlSubmenu = addTlMenuItem.querySelector(".menu-submenu");

    // Ações do Submenu
    const insertionOptions = [
        { mode: "end", icon: "fa-forward-step", label: "No Final da Timeline (Append)", shortcut: "2x Clique" },
        { mode: "playhead", icon: "fa-location-crosshairs", label: "Na Posição da Agulha (Playhead)", shortcut: "Shift + 2x Clique" },
        { mode: "first_gap", icon: "fa-arrows-to-dot", label: "No 1º Espaço Vazio (Primeiro Gap)", shortcut: "Ctrl + 2x Clique" },
        { mode: "next_gap", icon: "fa-forward", label: "No Próximo Espaço Vazio (Após Agulha)", shortcut: "Ctrl+Shift + 2x Clique" },
        { mode: "start", icon: "fa-backward-step", label: "No Início da Timeline (Frame 0)", shortcut: "Alt+Shift + 2x Clique" },
        { mode: "ripple", icon: "fa-arrows-left-right", label: "Inserir Empurrando (Ripple Insert)", shortcut: "Alt + 2x Clique" },
        { mode: "overlay", icon: "fa-layer-group", label: "Sobrepor em Pista Superior (Overlay)", shortcut: "Ctrl+Alt + 2x Clique" }
    ];

    if (window.TIMELINE_STATE?.selectedClipId) {
        insertionOptions.push({
            mode: "replace",
            icon: "fa-arrow-right-arrow-left",
            label: "Substituir Clipe Selecionado",
            shortcut: "Replace"
        });
    }

    insertionOptions.forEach(opt => {
        const subItem = document.createElement("div");
        subItem.className = "menu-item";
        subItem.innerHTML = `
            <i class="fa-solid ${opt.icon}"></i>
            <span class="menu-item-text">${opt.label}</span>
            <span class="menu-item-shortcut">${opt.shortcut}</span>
        `;
        subItem.addEventListener("click", (e) => {
            e.stopPropagation();
            menu.remove();
            runMediaInsert(opt.mode);
        });
        addTlSubmenu.appendChild(subItem);
    });

    // Clique direto no item-pai executa o modo padrão (end)
    addTlMenuItem.addEventListener("click", (e) => {
        if (e.target.closest(".menu-submenu")) return;
        menu.remove();
        runMediaInsert("end");
    });

    menu.appendChild(addTlMenuItem);

    // Ações de Ajustes em Lote para Cortes desta Mídia na Timeline
    const currentTimelineCuts = STATE.activeTimelineCuts || [];
    const mediaCutsOnTl = currentTimelineCuts.filter(c => (isVideo ? String(c.video_id) === String(item.id) : String(c.photo_id) === String(item.id)) && (window.TIMELINE_STATE ? window.TIMELINE_STATE.trackKindOf(c.track) !== "audio" : true));
    const totalMediaCutsOnTl = mediaCutsOnTl.length;

    if (totalMediaCutsOnTl > 0) {
        const adjustAllItem = document.createElement("div");
        adjustAllItem.className = "menu-item";
        adjustAllItem.innerHTML = `<i class="fa-solid fa-sliders" style="color:var(--accent);"></i><span class="menu-item-text" style="font-weight:600; color:var(--accent);">Ajustar Cortes na Timeline (${totalMediaCutsOnTl})</span>`;
        adjustAllItem.addEventListener("click", () => {
            menu.remove();
            const interaction = window.timelineInteraction || window.panelsManager?.timelineInteraction;
            if (interaction && window.TIMELINE_STATE && mediaCutsOnTl[0]) {
                interaction.syncMediaCutsMode = true;
                window.TIMELINE_STATE.selectClip(mediaCutsOnTl[0].id);
                interaction.showClipInspector(mediaCutsOnTl[0]);
                if (typeof window.showToast === "function") {
                    window.showToast(`Modo de edição sincronizada ativado para os ${totalMediaCutsOnTl} cortes de "${item.title || item.filename}".`, "info");
                }
            }
        });
        menu.appendChild(adjustAllItem);

        if (totalMediaCutsOnTl > 1) {
            const propAllItem = document.createElement("div");
            propAllItem.className = "menu-item";
            propAllItem.innerHTML = `<i class="fa-solid fa-clone" style="color:var(--color-violet, #c084fc);"></i><span class="menu-item-text">Propagar 1º corte p/ os demais (${totalMediaCutsOnTl})</span>`;
            propAllItem.addEventListener("click", () => {
                menu.remove();
                const interaction = window.timelineInteraction || window.panelsManager?.timelineInteraction;
                if (interaction && mediaCutsOnTl[0]) {
                    interaction.propagateAdjustmentsToAllMediaCuts(mediaCutsOnTl[0].id);
                }
            });
            menu.appendChild(propAllItem);
        }
    }

    // Separador
    const sep1 = document.createElement("div");
    sep1.className = "menu-separator";
    menu.appendChild(sep1);

    // Item: Renomear Título
    const renameItem = document.createElement("div");
    renameItem.className = "menu-item";
    renameItem.innerHTML = `<i class="fa-solid fa-pen-to-square"></i><span class="menu-item-text">${item.is_subclip ? "Renomear Subclipe" : "Renomear Título"}</span>`;
    renameItem.addEventListener("click", async () => {
        menu.remove();
        if (item.is_subclip) {
            const currentTitle = item.title || item.name || "";
            const novo = await (window.showPromptDialog || showPromptDialog)({
                targetEl: cardEl,
                title: "Renomear Subclipe",
                message: "Digite o novo nome para o subclipe:",
                defaultValue: currentTitle,
                confirmText: "Renomear"
            });
            if (novo && novo.trim() && novo.trim() !== currentTitle) {
                renameSubclip(item.id, novo.trim());
                if (typeof window.showToast === "function") {
                    window.showToast("Subclipe renomeado com sucesso!", "success", cardEl);
                }
            }
        } else {
            startInlineTitleEditing(cardEl, item, kind);
        }
    });
    menu.appendChild(renameItem);

    // Item: Alternar Exibição de Nome
    const toggleTitleItem = document.createElement("div");
    toggleTitleItem.className = "menu-item";
    const toggleIcon = forceRealFilename ? "fa-file-signature" : "fa-font";
    const toggleText = forceRealFilename ? "Mostrar Título Contextual" : "Mostrar Nome do Arquivo Real";
    toggleTitleItem.innerHTML = `<i class="fa-solid ${toggleIcon}"></i><span class="menu-item-text">${toggleText}</span>`;
    toggleTitleItem.addEventListener("click", () => {
        menu.remove();
        if (!window.titleDisplayPreferences) window.titleDisplayPreferences = {};
        window.titleDisplayPreferences[item.id] = forceRealFilename ? "friendly" : "filename";
        localStorage.setItem("titleDisplayPreferences", JSON.stringify(window.titleDisplayPreferences));
        if (isVideo) {
            STATE.emit("videosUpdated", STATE.allVideos);
        } else {
            STATE.emit("photosUpdated", STATE.allPhotos);
        }
    });
    menu.appendChild(toggleTitleItem);

    // Item: Buscar Mídias Similares
    const similarItem = document.createElement("div");
    similarItem.className = "menu-item";
    similarItem.innerHTML = `<i class="fa-solid fa-images"></i><span class="menu-item-text">Buscar Mídias Similares</span>`;
    similarItem.addEventListener("click", () => {
        menu.remove();
        if (typeof window.showSimilarMedia === "function") {
            window.showSimilarMedia(kind, item.id, { label: item.title || item.filename });
        }
    });
    menu.appendChild(similarItem);

    // Item: Definir Frame Atual como Miniatura (Vídeo)
    if (isVideo) {
        const thumbItem = document.createElement("div");
        thumbItem.className = "menu-item";
        thumbItem.innerHTML = `<i class="fa-solid fa-camera"></i><span class="menu-item-text">Definir Frame Atual como Miniatura</span>`;
        thumbItem.addEventListener("click", () => {
            menu.remove();
            let curTime = 0.0;
            const sourceVideo = document.getElementById("source-video");
            if (sourceVideo && !isNaN(sourceVideo.currentTime)) {
                curTime = sourceVideo.currentTime;
            } else if (STATE.activeVideo && STATE.activeVideo.id === item.id && STATE.currentTime !== undefined) {
                curTime = STATE.currentTime;
            }
            if (typeof window.setVideoThumbnail === "function") {
                window.setVideoThumbnail(item.id, curTime);
            }
        });
        menu.appendChild(thumbItem);
    }

    // Item: Ver Metadados / Decupagem
    const inspectItem = document.createElement("div");
    inspectItem.className = "menu-item";
    inspectItem.innerHTML = `<i class="fa-solid fa-circle-info"></i><span class="menu-item-text">Ver Metadados / Decupagem</span>`;
    inspectItem.addEventListener("click", () => {
        menu.remove();
        if (isVideo) {
            STATE.activeVideo = item;
        } else {
            STATE.activePhoto = item;
        }
        if (window.libraryInstance && typeof window.libraryInstance.openQuickInspector === 'function') {
            window.libraryInstance.openQuickInspector(kind, item);
        } else if (window.panelsManager && typeof window.panelsManager.openInspector === 'function') {
            window.panelsManager.openInspector(item);
        }
    });
    menu.appendChild(inspectItem);

    // Separador
    const sep2 = document.createElement("div");
    sep2.className = "menu-separator";
    menu.appendChild(sep2);

    // Submenu de Camadas de IA & Decupagem Completa
    const targetMediaId = (item.is_subclip && item.parent_video_id) ? item.parent_video_id : item.id;
    const aiLayersMenuItem = document.createElement("div");
    aiLayersMenuItem.className = "menu-item menu-item-has-submenu";
    aiLayersMenuItem.innerHTML = `
        <i class="fa-solid fa-wand-magic-sparkles" style="color:var(--accent);"></i>
        <span class="menu-item-text" style="font-weight:600;">Camadas de IA & Decupagem</span>
        <i class="fa-solid fa-chevron-right menu-item-chevron"></i>
        <div class="menu-submenu" style="min-width: 250px;"></div>
    `;
    const aiSubmenu = aiLayersMenuItem.querySelector(".menu-submenu");

    // Ação Principal: ⚡ Executar Todas as Camadas de IA
    const runAllItem = document.createElement("div");
    runAllItem.className = "menu-item";
    runAllItem.style.background = "rgba(6, 182, 212, 0.12)";
    runAllItem.style.borderBottom = "1px solid var(--t-line-weak, rgba(255, 255, 255, 0.08))";
    runAllItem.style.marginBottom = "4px";
    runAllItem.innerHTML = `
        <i class="fa-solid fa-bolt" style="color:var(--accent);"></i>
        <span class="menu-item-text" style="color:var(--accent); font-weight:600;">Executar Todas as Camadas de IA</span>
    `;
    runAllItem.addEventListener("click", async () => {
        menu.remove();
        try {
            if (isVideo) {
                await CapIAuAPI.analyzeVideoAll(targetMediaId);
            } else {
                await CapIAuAPI.analyzePhotoAll(targetMediaId);
            }
            if (typeof window.showToast === "function") {
                window.showToast(`Análise completa de IA iniciada para "${item.filename || 'mídia'}"!`, "success");
            }
            if (typeof window.openTasksDrawerAndSwitchTab === "function") {
                window.openTasksDrawerAndSwitchTab();
            }
        } catch (err) {
            if (typeof window.showToast === "function") {
                window.showToast("Erro ao iniciar análise: " + err.message, "error");
            }
        }
    });
    aiSubmenu.appendChild(runAllItem);

    // Camada 4: Transcrição ASR (Vídeos)
    if (isVideo) {
        const isTranscribed = item.status === "transcribed" || (item.transcription && item.transcription.length > 0);
        const asrItem = document.createElement("div");
        asrItem.className = "menu-item";
        asrItem.innerHTML = `
            <i class="fa-solid fa-microphone-lines" style="color:${isTranscribed ? 'var(--color-emerald)' : 'var(--text-muted)'};"></i>
            <span class="menu-item-text">Camada 4: Transcrição ASR</span>
            <span class="ai-layer-badge ${isTranscribed ? 'done' : 'pending'}">${isTranscribed ? '<i class="fa-solid fa-check"></i> Feita' : 'Pendente'}</span>
        `;
        asrItem.addEventListener("click", async () => {
            menu.remove();
            const transcrever = async () => {
                try {
                    await CapIAuAPI.transcribeVideo(targetMediaId);
                    if (typeof window.showToast === "function") window.showToast("Transcrição ASR iniciada!", "success");
                    if (typeof window.openTasksDrawerAndSwitchTab === "function") window.openTasksDrawerAndSwitchTab();
                } catch (err) {
                    if (typeof window.showToast === "function") window.showToast("Erro na transcrição: " + err.message, "error");
                }
            };
            if (await conferirNomesAntes({ rotulo: `Transcrever ${item.filename || "este vídeo"}`, acao: transcrever })) transcrever();
        });
        aiSubmenu.appendChild(asrItem);
    }

    // Camada 5: Visão Multimodal (Vídeos e Fotos)
    const isVisionDone = Boolean(item.description || (item.tags && item.tags.length > 0) || item.status === "analyzed");
    const visionItem = document.createElement("div");
    visionItem.className = "menu-item";
    visionItem.innerHTML = `
        <i class="fa-solid fa-eye" style="color:${isVisionDone ? 'var(--color-emerald)' : 'var(--text-muted)'};"></i>
        <span class="menu-item-text">Camada 5: Visão Multimodal</span>
        <span class="ai-layer-badge ${isVisionDone ? 'done' : 'pending'}">${isVisionDone ? '<i class="fa-solid fa-check"></i> Feita' : 'Pendente'}</span>
    `;
    visionItem.addEventListener("click", async () => {
        menu.remove();
        try {
            if (isVideo) {
                await CapIAuAPI.analyzeVideoVision(targetMediaId);
                if (typeof window.showToast === "function") window.showToast("Análise visual do vídeo iniciada!", "success");
            } else {
                await CapIAuAPI.analyzePhotoVision(targetMediaId);
                if (typeof window.showToast === "function") window.showToast("Análise visual da foto concluída!", "success");
                if (window.libraryInstance) await window.libraryInstance.reloadData();
            }
            if (typeof window.openTasksDrawerAndSwitchTab === "function") window.openTasksDrawerAndSwitchTab();
        } catch (err) {
            if (typeof window.showToast === "function") window.showToast("Erro na visão: " + err.message, "error");
        }
    });
    aiSubmenu.appendChild(visionItem);

    // Camada 6: Detecção Facial (InsightFace)
    const isFacesDone = Boolean(item.face_count > 0 || item.faces_detected > 0);
    const facesItem = document.createElement("div");
    facesItem.className = "menu-item";
    facesItem.innerHTML = `
        <i class="fa-solid fa-user-tag" style="color:${isFacesDone ? 'var(--color-emerald)' : 'var(--text-muted)'};"></i>
        <span class="menu-item-text">Camada 6: Detecção Facial</span>
        <span class="ai-layer-badge ${isFacesDone ? 'done' : 'pending'}">${isFacesDone ? '<i class="fa-solid fa-check"></i> Feita' : 'Pendente'}</span>
    `;
    facesItem.addEventListener("click", async () => {
        menu.remove();
        try {
            const projectId = getActiveProjectId();
            if (isVideo) {
                await CapIAuAPI.analyzeVideoAll(targetMediaId);
            } else {
                await CapIAuAPI.request(`/api/faces/photo/${targetMediaId}/detect?project_id=${projectId}&image_path=${encodeURIComponent(item.filepath || '')}`, { method: "POST" });
            }
            if (typeof window.showToast === "function") window.showToast("Detecção facial concluída!", "success");
            if (window.libraryInstance) await window.libraryInstance.reloadData();
        } catch (err) {
            if (typeof window.showToast === "function") window.showToast("Erro na detecção facial: " + err.message, "error");
        }
    });
    aiSubmenu.appendChild(facesItem);

    // Camada 7: Indexação Vetorial (Qdrant)
    const isIndexDone = Boolean(item.status === "transcribed" || item.status === "analyzed" || isVisionDone);
    const indexItem = document.createElement("div");
    indexItem.className = "menu-item";
    indexItem.innerHTML = `
        <i class="fa-solid fa-database" style="color:${isIndexDone ? 'var(--color-emerald)' : 'var(--text-muted)'};"></i>
        <span class="menu-item-text">Camada 7: Indexação Vetorial</span>
        <span class="ai-layer-badge ${isIndexDone ? 'done' : 'pending'}">${isIndexDone ? '<i class="fa-solid fa-check"></i> Feita' : 'Pendente'}</span>
    `;
    indexItem.addEventListener("click", async () => {
        menu.remove();
        try {
            if (isVideo) {
                await CapIAuAPI.analyzeVideoVision(targetMediaId);
            } else {
                await CapIAuAPI.analyzePhotoVision(targetMediaId);
            }
            if (typeof window.showToast === "function") window.showToast("Indexação vetorial sincronizada no Qdrant!", "success");
        } catch (err) {
            if (typeof window.showToast === "function") window.showToast("Erro na indexação: " + err.message, "error");
        }
    });
    aiSubmenu.appendChild(indexItem);

    menu.appendChild(aiLayersMenuItem);

    // Item: Alterar Categoria (com Submenu)
    const catMenuItem = document.createElement("div");
    catMenuItem.className = "menu-item menu-item-has-submenu";
    catMenuItem.innerHTML = `
        <i class="fa-solid fa-tag"></i>
        <span class="menu-item-text">Alterar Categoria</span>
        <i class="fa-solid fa-chevron-right menu-item-chevron"></i>
        <div class="menu-submenu"></div>
    `;
    const submenu = catMenuItem.querySelector(".menu-submenu");
    
    Object.entries(CATEGORY_LABELS).forEach(([catKey, catName]) => {
        const subItem = document.createElement("div");
        subItem.className = "menu-item";
        const isCurrent = (item.category || "").toLowerCase() === catKey.toLowerCase();
        subItem.innerHTML = `
            <span class="menu-item-text">${catName}</span>
            ${isCurrent ? '<i class="fa-solid fa-check" style="color:var(--accent); font-size:var(--fs-10); margin-left:auto; width:auto;"></i>' : ''}
        `;
        subItem.addEventListener("click", async (ev) => {
            ev.stopPropagation();
            menu.remove();
            try {
                if (isVideo) {
                    await CapIAuAPI.updateVideoCategory(item.id, catKey);
                    item.category = catKey;
                    if (catKey === "depoimento") item.video_type = "interview";
                    else item.video_type = "broll";
                } else {
                    await CapIAuAPI.updatePhotoCategory(item.id, catKey);
                    item.category = catKey;
                }
                if (window.libraryInstance) await window.libraryInstance.reloadData();
                if (typeof window.showToast === "function") {
                    window.showToast(`Categoria alterada para "${catName}"!`, "success");
                }
            } catch (err) {
                if (typeof window.showToast === "function") {
                    window.showToast("Erro ao mudar categoria: " + err.message, "error");
                } else {
                    alert("Erro ao mudar categoria: " + err.message);
                }
            }
        });
        submenu.appendChild(subItem);
    });
    menu.appendChild(catMenuItem);

    // Separador
    const sep3 = document.createElement("div");
    sep3.className = "menu-separator";
    menu.appendChild(sep3);

    // Item: Mostrar no Windows Explorer
    const explorerItem = document.createElement("div");
    explorerItem.className = "menu-item";
    explorerItem.innerHTML = `<i class="fa-solid fa-folder-open" style="color:var(--accent);"></i><span class="menu-item-text">Mostrar no Windows Explorer</span>`;
    explorerItem.addEventListener("click", async () => {
        menu.remove();
        try {
            if (item.filepath) {
                await CapIAuAPI.openFolderInExplorer(item.filepath);
            } else {
                if (typeof window.showToast === "function") window.showToast("Caminho do arquivo não disponível.", "warning");
            }
        } catch (err) {
            if (typeof window.showToast === "function") window.showToast("Erro ao abrir Explorer: " + err.message, "error");
        }
    });
    menu.appendChild(explorerItem);

    // Item: Copiar Caminho do Arquivo
    const copyPathItem = document.createElement("div");
    copyPathItem.className = "menu-item";
    copyPathItem.innerHTML = `<i class="fa-solid fa-copy"></i><span class="menu-item-text">Copiar Caminho do Arquivo</span>`;
    copyPathItem.addEventListener("click", () => {
        menu.remove();
        const filePath = item.filepath || item.filename || "";
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(filePath).then(() => {
                if (typeof window.showToast === "function") {
                    window.showToast("Caminho copiado para a área de transferência!", "success");
                }
            }).catch(() => {
                showPromptDialog({ title: "Caminho do Arquivo", message: "Copie o caminho do arquivo abaixo:", defaultValue: filePath });
            });
        } else {
            showPromptDialog({ title: "Caminho do Arquivo", message: "Copie o caminho do arquivo abaixo:", defaultValue: filePath });
        }
    });
    menu.appendChild(copyPathItem);

    // Item: Mover para Pasta (Bin)...
    const moveToBinItem = document.createElement("div");
    moveToBinItem.className = "menu-item";
    moveToBinItem.innerHTML = `<i class="fa-solid fa-folder-tree" style="color:var(--color-violet);"></i><span class="menu-item-text">Mover para Pasta (Bin)...</span>`;
    moveToBinItem.addEventListener("click", () => {
        menu.remove();
        promptMoveMediaToBin(item, kind);
    });
    menu.appendChild(moveToBinItem);

    // Item: Atribuir Smart Bin (IA) com Submenu
    const smartBinMenuItem = document.createElement("div");
    smartBinMenuItem.className = "menu-item menu-item-has-submenu";
    smartBinMenuItem.innerHTML = `
        <i class="fa-solid fa-brain" style="color:var(--accent);"></i>
        <span class="menu-item-text">Atribuir Smart Bin (IA)</span>
        <i class="fa-solid fa-chevron-right menu-item-chevron"></i>
        <div class="menu-submenu" style="min-width: 250px;"></div>
    `;
    const sbSubmenu = smartBinMenuItem.querySelector(".menu-submenu");

    const currentSmartBin = getMediaSmartBin(item);
    const key = mediaFolderKey(item);
    const hasManualOverride = Boolean(manualSmartBinsMap[key]);

    // Opção: 🤖 Automático (Classificação IA)
    const autoItem = document.createElement("div");
    autoItem.className = "menu-item";
    autoItem.innerHTML = `
        <i class="fa-solid fa-wand-magic-sparkles" style="color:var(--accent);"></i>
        <span class="menu-item-text">🤖 Automático (Classificação IA)</span>
        ${!hasManualOverride ? '<i class="fa-solid fa-check" style="color:var(--accent); font-size:var(--fs-10); margin-left:auto; width:auto;"></i>' : ''}
    `;
    autoItem.addEventListener("click", (ev) => {
        ev.stopPropagation();
        menu.remove();
        setMediaManualSmartBin(item, "auto");
        if (window.libraryInstance) {
            window.libraryInstance.scheduleRenderMedia({ preserveScroll: true });
        }
        if (typeof window.showToast === "function") {
            window.showToast("Classificação automática da IA restaurada para esta mídia.", "info");
        }
    });
    sbSubmenu.appendChild(autoItem);

    const sbSep = document.createElement("div");
    sbSep.className = "menu-separator";
    sbSubmenu.appendChild(sbSep);

    // As 9 opções da taxonomia
    SMART_BINS_TAXONOMY.forEach(bin => {
        const subItem = document.createElement("div");
        subItem.className = "menu-item";
        const isCurrent = currentSmartBin === bin.id;
        subItem.innerHTML = `
            <span class="menu-item-text">${bin.label}</span>
            ${isCurrent ? '<i class="fa-solid fa-check" style="color:var(--accent); font-size:var(--fs-10); margin-left:auto; width:auto;"></i>' : ''}
        `;
        subItem.addEventListener("click", (ev) => {
            ev.stopPropagation();
            menu.remove();
            setMediaManualSmartBin(item, bin.id);
            if (window.libraryInstance) {
                window.libraryInstance.scheduleRenderMedia({ preserveScroll: true });
            }
            if (typeof window.showToast === "function") {
                window.showToast(`Mídia atribuída a "${bin.label}"!`, "success");
            }
        });
        sbSubmenu.appendChild(subItem);
    });
    menu.appendChild(smartBinMenuItem);

    // Item: Editar Metadados & Data
    const editMetaItem = document.createElement("div");
    editMetaItem.className = "menu-item";
    editMetaItem.innerHTML = `<i class="fa-solid fa-pen-to-square" style="color:var(--color-gold);"></i><span class="menu-item-text">Editar Metadados & Data...</span>`;
    editMetaItem.addEventListener("click", () => {
        menu.remove();
        promptEditMediaMetadata(item, kind);
    });
    menu.appendChild(editMetaItem);

    // Item: Relincar Arquivo Original
    const relinkItem = document.createElement("div");
    relinkItem.className = "menu-item";
    relinkItem.innerHTML = `<i class="fa-solid fa-link" style="color:var(--accent);"></i><span class="menu-item-text">Relincar Mídias / Buscar no Disco...</span>`;
    relinkItem.addEventListener("click", () => {
        menu.remove();
        promptRelinkMediaDialog(item.filepath ? item.filepath.substring(0, item.filepath.lastIndexOf('/')) : "");
    });
    menu.appendChild(relinkItem);

    // Item: Girar Mídia (+90°)
    const rotateItem = document.createElement("div");
    rotateItem.className = "menu-item";
    rotateItem.innerHTML = `<i class="fa-solid fa-rotate-right" style="color:var(--accent);"></i><span class="menu-item-text">Girar Mídia (+90°)</span><span style="margin-left:auto; font-size:var(--fs-10); color:var(--text-muted); padding-left:var(--sp-12);">R</span>`;
    rotateItem.addEventListener("click", async () => {
        menu.remove();
        try {
            const res = await CapIAuAPI.rotateMedia(kind, item.id, 90);
            item.rotation = res.rotation;
            if (kind === "video") {
                const globalV = (STATE.allVideos || []).find(v => String(v.id) === String(item.id));
                if (globalV) globalV.rotation = res.rotation;
                if (STATE.activeVideo && String(STATE.activeVideo.id) === String(item.id)) {
                    STATE.activeVideo.rotation = res.rotation;
                }
            } else {
                const globalP = (STATE.allPhotos || []).find(p => String(p.id) === String(item.id));
                if (globalP) globalP.rotation = res.rotation;
                if (STATE.activePhoto && String(STATE.activePhoto.id) === String(item.id)) {
                    STATE.activePhoto.rotation = res.rotation;
                }
            }
            if (window.libraryInstance) window.libraryInstance.scheduleRenderMedia({ preserveScroll: true });
            STATE.emit("mediaRotated", { mediaType: kind, mediaId: item.id, rotation: res.rotation, item });
            if (typeof window.showToast === "function") window.showToast(`Mídia rotacionada para ${res.rotation}°!`, "success");
        } catch (err) {
            alert("Erro ao girar mídia: " + err.message);
        }
    });
    menu.appendChild(rotateItem);

    if (isVideo) {
        // Item: Limpar Momentos Cruciais
        const clearCrucialItem = document.createElement("div");
        clearCrucialItem.className = "menu-item";
        const countCrucial = (item.crucial_moments && Array.isArray(item.crucial_moments)) ? item.crucial_moments.length : 0;
        clearCrucialItem.innerHTML = `<i class="fa-solid fa-sparkles" style="color:var(--color-violet);"></i><span class="menu-item-text">Limpar Momentos Cruciais (${countCrucial})</span>`;
        clearCrucialItem.addEventListener("click", async () => {
            menu.remove();
            try {
                const res = await CapIAuAPI.updateCrucialMoments(item.id, "set", null, []);
                item.crucial_moments = [];
                if (window.libraryInstance) window.libraryInstance.scheduleRenderMedia({ preserveScroll: true });
                if (typeof window.showToast === "function") window.showToast("Momentos cruciais resetados para padrão automático!", "info");
            } catch (err) {
                alert("Erro ao limpar momentos: " + err.message);
            }
        });
        menu.appendChild(clearCrucialItem);
    }

    // Separador
    const sep4 = document.createElement("div");
    sep4.className = "menu-separator";
    menu.appendChild(sep4);

    if (item.is_subclip) {
        // Item: Excluir Subclipe da Biblioteca (Não-destrutivo para a mídia física)
        const deleteSubclipItem = document.createElement("div");
        deleteSubclipItem.className = "menu-item menu-item-destructive";
        deleteSubclipItem.innerHTML = `<i class="fa-solid fa-trash-can"></i><span class="menu-item-text">Excluir Subclipe da Biblioteca</span>`;
        deleteSubclipItem.addEventListener("click", async () => {
            menu.remove();
            const clipName = item.title || item.name || "Subclipe";
            const ok = await (window.showConfirmModal || showConfirmModal)({
                target: cardEl,
                title: "Excluir Subclipe",
                message: `Deseja realmente excluir o subclipe "${clipName}" da biblioteca?\n\nO arquivo original não será afetado.`,
                confirmText: "Excluir Subclipe",
                danger: true
            });
            if (!ok) return;
            deleteSubclip(item.id);
            if (typeof window.showToast === "function") {
                window.showToast(`Subclipe "${clipName}" removido da biblioteca.`, "info", cardEl);
            }
        });
        menu.appendChild(deleteSubclipItem);
    } else {
        // Item: Limpar Proxy Físico (Destrutivo com Confirmação)
        const cleanProxyItem = document.createElement("div");
        cleanProxyItem.className = "menu-item menu-item-destructive";
        cleanProxyItem.innerHTML = `<i class="fa-solid fa-broom"></i><span class="menu-item-text">Deletar / Limpar Proxy</span>`;
        cleanProxyItem.addEventListener("click", async () => {
            menu.remove();
            const msg = `Deseja realmente excluir o arquivo proxy físico de "${item.filename}"?\n\nO clipe permanecerá no projeto, mas precisará ser recodificado para exibição local suave.`;
            const ok = await (window.showConfirmModal || showConfirmModal)({
                target: cardEl,
                title: "Deletar / Limpar Proxy",
                message: msg,
                confirmText: "Excluir Proxy",
                danger: true
            });
            if (!ok) return;
            try {
                if (isVideo) {
                    await CapIAuAPI.deleteVideoProxy(item.id);
                } else {
                    await CapIAuAPI.deletePhotoProxy(item.id);
                }
                if (typeof window.showToast === "function") {
                    window.showToast("Proxy físico removido com sucesso!", "success", cardEl);
                }
                if (window.libraryInstance) await window.libraryInstance.reloadData();
                else STATE.emit("projectChanged");
            } catch (err) {
                if (typeof window.showToast === "function") {
                    window.showToast("Erro ao excluir proxy: " + err.message, "error", cardEl);
                } else {
                    alert("Erro ao excluir proxy: " + err.message);
                }
            }
        });
        menu.appendChild(cleanProxyItem);

        // Item: Remover Mídia do Projeto (Destrutivo com Confirmação)
        const removeMediaItem = document.createElement("div");
        removeMediaItem.className = "menu-item menu-item-destructive";
        removeMediaItem.innerHTML = `<i class="fa-solid fa-trash-can"></i><span class="menu-item-text">Remover Mídia do Projeto</span>`;
        removeMediaItem.addEventListener("click", async () => {
            menu.remove();
            const msg = `⚠️ ATENÇÃO: Deseja remover permanentemente "${item.filename}" do projeto?\n\nTodos os dados de decupagem, transcrição e indexação visual serão excluídos do banco de dados.`;
            const ok = await (window.showConfirmModal || showConfirmModal)({
                target: cardEl,
                title: "Remover Mídia do Projeto",
                message: msg,
                confirmText: "Remover Mídia",
                danger: true
            });
            if (!ok) return;
            try {
                if (isVideo) {
                    await CapIAuAPI.deleteVideo(item.id);
                } else {
                    await CapIAuAPI.deletePhoto(item.id);
                }
                if (typeof window.showToast === "function") {
                    window.showToast("Mídia removida do projeto!", "info", cardEl);
                }
                if (window.libraryInstance) await window.libraryInstance.reloadData();
                else STATE.emit("projectChanged");
            } catch (err) {
                if (typeof window.showToast === "function") {
                    window.showToast("Erro ao remover mídia: " + err.message, "error", cardEl);
                } else {
                    alert("Erro ao remover mídia: " + err.message);
                }
            }
        });
        menu.appendChild(removeMediaItem);
    }

    targetDoc.body.appendChild(menu);

    // Posicionamento inteligente anti-overflow
    const menuRect = menu.getBoundingClientRect();
    const menuWidth = menuRect.width || 230;
    const menuHeight = menuRect.height || 380;

    let posX = e.clientX;
    let posY = e.clientY;

    if (posX + menuWidth > targetWin.innerWidth - 10) {
        posX = targetWin.innerWidth - menuWidth - 10;
    }
    const allSubmenus = menu.querySelectorAll(".menu-submenu");
    if (posX + menuWidth + 280 > targetWin.innerWidth) {
        allSubmenus.forEach(sm => sm.classList.add("submenu-left"));
    }
    if (posY + menuHeight > targetWin.innerHeight - 10) {
        posY = Math.max(10, targetWin.innerHeight - menuHeight - 10);
    }

    menu.style.left = `${Math.max(10, posX)}px`;
    menu.style.top = `${Math.max(10, posY)}px`;

    const closeHandler = (ev) => {
        if (!menu.contains(ev.target)) {
            menu.remove();
            cleanup();
        }
    };
    const keyHandler = (ev) => {
        if (ev.key === "Escape") {
            menu.remove();
            cleanup();
        }
    };
    const scrollHandler = () => {
        menu.remove();
        cleanup();
    };

    const cleanup = () => {
        targetDoc.removeEventListener("pointerdown", closeHandler, true);
        targetDoc.removeEventListener("keydown", keyHandler, true);
        targetWin.removeEventListener("scroll", scrollHandler, true);
    };

    setTimeout(() => {
        targetDoc.addEventListener("pointerdown", closeHandler, true);
        targetDoc.addEventListener("keydown", keyHandler, true);
        targetWin.addEventListener("scroll", scrollHandler, true);
    }, 10);
}
window.showMediaContextMenu = showMediaContextMenu;
window.createSubclip = createSubclip;
window.deleteSubclipItem = deleteSubclip;
window.renameSubclip = renameSubclip;
window.getProjectSubclips = getProjectSubclips;
window.getCandidateTitlesForSubclip = getCandidateTitlesForSubclip;

// ── MENU DE CONTEXTO E GESTÃO DE BINS VIRTUAIS ───────────────────────

export async function uploadMediaFiles(fileList, targetFolderPath = "root") {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;

    const projectId = getActiveProjectId();
    const formData = new FormData();
    formData.append("project_id", projectId);

    for (let i = 0; i < files.length; i++) {
        formData.append("files", files[i]);
    }

    try {
        if (typeof window.showToast === "function") {
            window.showToast(`Importando ${files.length} arquivo(s)...`, "info");
        }
        const res = await fetch("/api/ingest/upload-files", {
            method: "POST",
            body: formData
        });
        const data = await res.json();
        if (data && data.status === "success") {
            if (targetFolderPath && targetFolderPath !== "root") {
                virtualDeletedFolders.delete(targetFolderPath);
                virtualEmptyFolders.add(targetFolderPath);
                saveVirtualFoldersState(projectId);
            }
            if (typeof window.showToast === "function") {
                window.showToast(`${data.count || files.length} arquivo(s) importado(s) com sucesso!`, "success");
            }
            if (window.libraryInstance) await window.libraryInstance.reloadData();
            else STATE.emit("projectChanged");

            if (typeof window.openTasksDrawerAndSwitchTab === "function") {
                window.openTasksDrawerAndSwitchTab();
            }
        } else {
            throw new Error((data && (data.message || data.detail)) || "Falha na ingestão dos arquivos.");
        }
    } catch (err) {
        if (typeof window.showToast === "function") {
            window.showToast("Erro ao importar arquivos: " + err.message, "error");
        } else {
            alert("Erro ao importar arquivos: " + err.message);
        }
    }
}
window.uploadMediaFiles = uploadMediaFiles;

export function promptExternalPathIngest(targetFolderPath = "root") {
    const targetDoc = document.querySelector("#sidebar-left")?.ownerDocument || (window.popoutWindows?.["sidebar-left"]?.document) || document;
    const modal = targetDoc.createElement("div");
    modal.className = "modal-overlay";
    modal.style.display = "flex";
    modal.style.zIndex = "9999999";
    modal.innerHTML = `
        <div class="modal-content glassmorphism" style="max-width: 460px; padding: var(--sp-20); border-radius: 8px;">
            <div class="modal-header" style="margin-bottom: var(--sp-14); display: flex; justify-content: space-between; align-items: center;">
                <h2 style="font-size: var(--fs-14); color: var(--text-primary); display: flex; align-items: center; gap: var(--sp-8); margin: 0;">
                    <i class="fa-solid fa-link" style="color: var(--accent);"></i> Vincular Pasta Local / HD Externo
                </h2>
                <button class="btn-close-modal" id="btn-close-external-ingest" style="background: none; border: none; color: var(--text-secondary); cursor: pointer; font-size: var(--fs-16);">&times;</button>
            </div>
            <div class="modal-body">
                <p style="font-size: var(--fs-11); color: var(--text-secondary); line-height: 1.5; margin-bottom: var(--sp-12);">
                    Informe o caminho absoluto da pasta no disco ou HD externo. Os arquivos serão catalogados <strong>in-place (sem cópia de arquivos)</strong>.
                </p>
                <label style="font-size: var(--fs-11); color: var(--text-secondary); margin-bottom: var(--sp-6); display: block;">Caminho da Pasta:</label>
                <div style="display: flex; gap: var(--sp-6);">
                    <input type="text" id="external-path-input" placeholder="Ex: D:/Gravacoes/Documentario ou E:\\Acervo" style="flex: 1; box-sizing: border-box; background: rgba(0,0,0,0.35); border: 1px solid var(--border-glass); padding: var(--sp-8) var(--sp-10); border-radius: 4px; color: #fff; font-size: var(--fs-12); font-family: monospace;">
                    <button id="btn-browse-win" class="btn-outline" title="Procurar no Windows" style="padding: 0 var(--sp-10); font-size: var(--fs-11); white-space: nowrap; display: flex; align-items: center; gap: var(--sp-4);">
                        <i class="fa-solid fa-folder-open"></i> Procurar...
                    </button>
                </div>
                <div id="browse-hint" style="font-size: var(--fs-10); color: var(--text-muted, #888); margin-top: var(--sp-6);">
                    Dica: Você pode copiar e colar o caminho da barra de endereços do Explorer.
                </div>
            </div>
            <div class="modal-footer" style="display: flex; justify-content: flex-end; gap: var(--sp-8); margin-top: var(--sp-18);">
                <button id="btn-cancel-external-ingest" class="btn-outline">Cancelar</button>
                <button id="btn-confirm-external-ingest" class="btn-primary" style="--primary-bg: var(--accent); --primary-ink: #000; font-weight: 600;">Vincular In-Place</button>
            </div>
        </div>
    `;
    targetDoc.body.appendChild(modal);

    const input = modal.querySelector("#external-path-input");
    const btnBrowse = modal.querySelector("#btn-browse-win");
    setTimeout(() => input?.focus(), 50);

    const close = () => modal.remove();
    modal.querySelector("#btn-close-external-ingest").onclick = close;
    modal.querySelector("#btn-cancel-external-ingest").onclick = close;

    btnBrowse.onclick = async () => {
        try {
            const resp = await CapIAuAPI.selectFolder();
            if (resp && resp.status === "success" && resp.path) {
                input.value = resp.path;
            } else if (resp && resp.status === "unsupported") {
                if (typeof window.showToast === "function") {
                    window.showToast("Diálogo nativo indisponível no ambiente do servidor. Digite ou cole o caminho no campo.", "info");
                }
            }
        } catch (e) {
            console.warn("[BrowseWin] Erro ao abrir seletor:", e);
        }
    };

    modal.querySelector("#btn-confirm-external-ingest").onclick = async () => {
        const pathVal = input.value.trim();
        if (!pathVal) {
            if (typeof window.showToast === "function") window.showToast("Informe o caminho da pasta.", "warning");
            return;
        }
        close();
        const projectId = getActiveProjectId();
        const folderName = pathVal.replace(/[\\\/]+$/, '').split(/[\\\/]/).pop() || "Pasta";

        promptFolderImportTarget(folderName, targetFolderPath, async (chosenVirtualFolder, isNewBin) => {
            try {
                if (typeof window.showToast === "function") window.showToast("Iniciando vinculação in-place...", "info");
                await CapIAuAPI.triggerExternalIngest(pathVal, projectId, chosenVirtualFolder);
                if (isNewBin || (chosenVirtualFolder && chosenVirtualFolder !== "root")) {
                    virtualDeletedFolders.delete(chosenVirtualFolder);
                    virtualEmptyFolders.add(chosenVirtualFolder);
                    saveVirtualFoldersState(projectId);
                }
                if (typeof window.showToast === "function") {
                    window.showToast("Vinculação de pasta iniciada em background!", "success");
                }
                if (window.libraryInstance) await window.libraryInstance.reloadData();
                else STATE.emit("projectChanged");

                if (typeof window.openTasksDrawerAndSwitchTab === "function") {
                    window.openTasksDrawerAndSwitchTab();
                }
            } catch (err) {
                if (typeof window.showToast === "function") window.showToast("Erro na vinculação: " + err.message, "error");
            }
        });
    };
}
window.promptExternalPathIngest = promptExternalPathIngest;

export function showImportChoicesMenu(anchorEl, targetFolderPath = "root") {
    const targetDoc = anchorEl?.ownerDocument || document;
    const targetWin = targetDoc.defaultView || window;

    const oldMenus = targetDoc.querySelectorAll(".custom-context-menu");
    oldMenus.forEach(m => m.remove());

    const menu = targetDoc.createElement("div");
    menu.id = "custom-import-choices-menu";
    menu.className = "custom-context-menu";
    menu.style.zIndex = "999999";

    // Opção 1: Importar Arquivos Individuais
    const filesItem = targetDoc.createElement("div");
    filesItem.className = "menu-item";
    filesItem.innerHTML = `<i class="fa-solid fa-film" style="color:var(--color-violet);"></i><span class="menu-item-text">Importar Arquivos de Mídia...</span>`;
    filesItem.addEventListener("click", () => {
        menu.remove();
        const input = targetDoc.createElement("input");
        input.type = "file";
        input.multiple = true;
        input.accept = "video/*,audio/*,image/*,.mp4,.mov,.mxf,.mts,.mkv,.avi,.wav,.mp3,.m4a,.bwf,.jpg,.jpeg,.png,.tiff,.arw,.cr2,.nef,.dng,.pef,.raf,.orf,.rw2,.raw";
        input.style.display = "none";
        targetDoc.body.appendChild(input);
        input.addEventListener("change", async () => {
            const files = Array.from(input.files || []);
            if (files.length > 0) {
                await uploadMediaFiles(files, targetFolderPath);
            }
            input.remove();
        });
        input.click();
    });
    menu.appendChild(filesItem);

    // Opção 2: Importar Pasta Inteira (Upload pelo Navegador)
    const folderUploadItem = targetDoc.createElement("div");
    folderUploadItem.className = "menu-item";
    folderUploadItem.innerHTML = `<i class="fa-solid fa-folder-open" style="color:var(--color-gold);"></i><span class="menu-item-text">Importar Pasta (Navegador)...</span>`;
    folderUploadItem.addEventListener("click", () => {
        menu.remove();
        const input = targetDoc.createElement("input");
        input.type = "file";
        input.webkitdirectory = true;
        input.directory = true;
        input.multiple = true;
        input.style.display = "none";
        targetDoc.body.appendChild(input);
        input.addEventListener("change", async () => {
            const files = Array.from(input.files || []);
            if (files.length === 0) {
                input.remove();
                return;
            }
            const supportedExts = new Set([
                ".mp4", ".mov", ".mxf", ".mts", ".mkv", ".avi",
                ".wav", ".mp3", ".m4a", ".bwf", ".flac", ".aac",
                ".jpg", ".jpeg", ".png", ".tiff", ".webp",
                ".arw", ".cr2", ".cr3", ".nef", ".dng", ".pef", ".raf", ".orf", ".rw2", ".raw"
            ]);
            const mediaFiles = files.filter(f => {
                const ext = "." + f.name.split(".").pop().toLowerCase();
                return supportedExts.has(ext);
            });
            if (mediaFiles.length === 0) {
                if (typeof window.showToast === "function") {
                    window.showToast("Nenhum arquivo de mídia suportado encontrado na pasta.", "warning");
                }
                input.remove();
                return;
            }
            let folderName = "";
            if (mediaFiles[0].webkitRelativePath) {
                folderName = mediaFiles[0].webkitRelativePath.split("/")[0];
            }

            promptFolderImportTarget(folderName || "Pasta", targetFolderPath, async (chosenVirtualFolder) => {
                await uploadMediaFiles(mediaFiles, chosenVirtualFolder);
                input.remove();
            });
        });
        input.click();
    });
    menu.appendChild(folderUploadItem);

    // Opção 3: Vincular Pasta Local / HD Externo (In-place Link)
    const folderLinkItem = targetDoc.createElement("div");
    folderLinkItem.className = "menu-item";
    folderLinkItem.innerHTML = `<i class="fa-solid fa-link" style="color:var(--accent);"></i><span class="menu-item-text">Vincular Pasta / HD Externo (In-Place)...</span>`;
    folderLinkItem.addEventListener("click", () => {
        menu.remove();
        promptExternalPathIngest(targetFolderPath);
    });
    menu.appendChild(folderLinkItem);

    targetDoc.body.appendChild(menu);

    if (anchorEl && typeof anchorEl.getBoundingClientRect === "function") {
        const rect = anchorEl.getBoundingClientRect();
        let left = rect.left;
        let top = rect.bottom + 4;
        if (left + 280 > targetWin.innerWidth) left = targetWin.innerWidth - 290;
        if (top + 120 > targetWin.innerHeight) top = rect.top - 120;
        menu.style.left = `${Math.max(10, left)}px`;
        menu.style.top = `${Math.max(10, top)}px`;
    } else {
        menu.style.left = "50%";
        menu.style.top = "50%";
        menu.style.transform = "translate(-50%, -50%)";
    }

    const closeHandler = (ev) => {
        if (!menu.contains(ev.target) && (!anchorEl || !anchorEl.contains(ev.target))) {
            menu.remove();
            targetDoc.removeEventListener("pointerdown", closeHandler, true);
        }
    };
    setTimeout(() => targetDoc.addEventListener("pointerdown", closeHandler, true), 10);
}
window.showImportChoicesMenu = showImportChoicesMenu;

export async function handleHeaderImportClick(anchorEl) {
    const btn = anchorEl || document.getElementById("btn-add-media");
    showImportChoicesMenu(btn, "root");
}
window.handleHeaderImportClick = handleHeaderImportClick;

export async function handleImportToFolder(targetFolderPath, anchorEl) {
    showImportChoicesMenu(anchorEl, targetFolderPath);
}
window.handleImportToFolder = handleImportToFolder;

export function promptCreateSubfolder(parentFolderPath) {
    const targetDoc = document.querySelector("#sidebar-left")?.ownerDocument || (window.popoutWindows?.["sidebar-left"]?.document) || document;
    const modal = targetDoc.createElement("div");
    modal.className = "modal-overlay";
    modal.style.display = "flex";
    modal.innerHTML = `
        <div class="modal-content glassmorphism" style="max-width: 380px; padding: var(--sp-18);">
            <div class="modal-header" style="margin-bottom: var(--sp-12);">
                <h2 style="font-size: var(--fs-14); color: var(--text-primary); display: flex; align-items: center; gap: var(--sp-8);">
                    <i class="fa-solid fa-folder-plus" style="color: var(--color-violet);"></i> Nova Subpasta
                </h2>
                <button class="btn-close-modal" id="btn-close-subfolder">&times;</button>
            </div>
            <div class="modal-body">
                <label style="font-size: var(--fs-11); color: var(--text-secondary); margin-bottom: var(--sp-6); display: block;">Nome da Pasta:</label>
                <input type="text" id="subfolder-name-input" placeholder="Ex: Entrevistas Principais" style="width: 100%; box-sizing: border-box; background: rgba(0,0,0,0.3); border: 1px solid var(--border-glass); padding: var(--sp-6) var(--sp-10); border-radius: 4px; color: #fff; font-size: var(--fs-12);">
            </div>
            <div class="modal-footer" style="display: flex; justify-content: flex-end; gap: var(--sp-8); margin-top: var(--sp-14);">
                <button id="btn-cancel-subfolder" class="btn-outline">Cancelar</button>
                <button id="btn-confirm-subfolder" class="btn-primary">Criar Pasta</button>
            </div>
        </div>
    `;
    targetDoc.body.appendChild(modal);

    const input = modal.querySelector("#subfolder-name-input");
    setTimeout(() => input?.focus(), 50);

    const close = () => modal.remove();
    modal.querySelector("#btn-close-subfolder").onclick = close;
    modal.querySelector("#btn-cancel-subfolder").onclick = close;

    const submit = () => {
        const val = input.value.trim();
        if (!val) return;
        close();
        const projectId = getActiveProjectId();
        const newPath = parentFolderPath === "root" ? `root/${val}` : `${parentFolderPath}/${val}`;
        virtualDeletedFolders.delete(newPath);
        virtualEmptyFolders.add(newPath);
        openFoldersSet.add(parentFolderPath);
        openFoldersSet.add(newPath);
        saveVirtualFoldersState(projectId);
        if (window.libraryInstance) window.libraryInstance.reloadData();
        if (typeof window.showToast === "function") {
            window.showToast(`Subpasta "${val}" criada!`, "success");
        }
    };

    modal.querySelector("#btn-confirm-subfolder").onclick = submit;
    input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
            e.preventDefault();
            submit();
        } else if (e.key === "Escape") {
            e.preventDefault();
            close();
        }
    });
}

export function promptRenameFolder(folderPath, currentName) {
    const targetDoc = document.querySelector("#sidebar-left")?.ownerDocument || (window.popoutWindows?.["sidebar-left"]?.document) || document;
    const modal = targetDoc.createElement("div");
    modal.className = "modal-overlay";
    modal.style.display = "flex";
    modal.innerHTML = `
        <div class="modal-content glassmorphism" style="max-width: 380px; padding: var(--sp-18);">
            <div class="modal-header" style="margin-bottom: var(--sp-12);">
                <h2 style="font-size: var(--fs-14); color: var(--text-primary); display: flex; align-items: center; gap: var(--sp-8);">
                    <i class="fa-solid fa-pen-to-square" style="color: var(--accent);"></i> Renomear Pasta
                </h2>
                <button class="btn-close-modal" id="btn-close-rename-folder">&times;</button>
            </div>
            <div class="modal-body">
                <label style="font-size: var(--fs-11); color: var(--text-secondary); margin-bottom: var(--sp-6); display: block;">Novo Nome:</label>
                <input type="text" id="rename-folder-input" value="${escapeHtml(currentName)}" style="width: 100%; box-sizing: border-box; background: rgba(0,0,0,0.3); border: 1px solid var(--border-glass); padding: var(--sp-6) var(--sp-10); border-radius: 4px; color: #fff; font-size: var(--fs-12);">
            </div>
            <div class="modal-footer" style="display: flex; justify-content: flex-end; gap: var(--sp-8); margin-top: var(--sp-14);">
                <button id="btn-cancel-rename-folder" class="btn-outline">Cancelar</button>
                <button id="btn-confirm-rename-folder" class="btn-primary">Salvar</button>
            </div>
        </div>
    `;
    targetDoc.body.appendChild(modal);

    const input = modal.querySelector("#rename-folder-input");
    setTimeout(() => {
        input?.focus();
        input?.select();
    }, 50);

    const close = () => modal.remove();
    modal.querySelector("#btn-close-rename-folder").onclick = close;
    modal.querySelector("#btn-cancel-rename-folder").onclick = close;

    const submit = () => {
        const val = input.value.trim();
        if (!val || val === currentName) {
            close();
            return;
        }
        close();
        const projectId = getActiveProjectId();
        const parentParts = folderPath.split("/");
        parentParts.pop();
        const newPath = [...parentParts, val].join("/");

        if (virtualEmptyFolders.has(folderPath)) {
            virtualEmptyFolders.delete(folderPath);
            virtualEmptyFolders.add(newPath);
        }
        virtualDeletedFolders.delete(newPath);
        if (virtualFolderColors[folderPath]) {
            virtualFolderColors[newPath] = virtualFolderColors[folderPath];
            delete virtualFolderColors[folderPath];
        }
        Object.keys(virtualFolderMap).forEach(id => {
            if (virtualFolderMap[id] === folderPath || virtualFolderMap[id].startsWith(folderPath + "/")) {
                virtualFolderMap[id] = virtualFolderMap[id].replace(folderPath, newPath);
            }
        });
        saveVirtualFoldersState(projectId);
        if (window.libraryInstance) window.libraryInstance.reloadData();
        if (typeof window.showToast === "function") {
            window.showToast(`Pasta renomeada para "${val}"!`, "success");
        }
    };

    modal.querySelector("#btn-confirm-rename-folder").onclick = submit;
    input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
            e.preventDefault();
            submit();
        } else if (e.key === "Escape") {
            e.preventDefault();
            close();
        }
    });
}

export function setBinColor(folderPath, hexColor) {
    const projectId = getActiveProjectId();
    virtualFolderColors[folderPath] = hexColor;
    saveVirtualFoldersState(projectId);
    if (window.libraryInstance) window.libraryInstance.reloadData();
    if (typeof window.showToast === "function") {
        window.showToast("Cor do bin definida com sucesso!", "success");
    }
}

export function confirmDeleteVirtualFolder(folderPath, folderName) {
    const targetDoc = document.querySelector("#sidebar-left")?.ownerDocument || (window.popoutWindows?.["sidebar-left"]?.document) || document;
    const modal = targetDoc.createElement("div");
    modal.className = "modal-overlay";
    modal.style.display = "flex";
    modal.innerHTML = `
        <div class="modal-content glassmorphism" style="max-width: 440px; padding: var(--sp-20);">
            <div class="modal-header" style="margin-bottom: var(--sp-12);">
                <h2 style="font-size: var(--fs-16); color: var(--color-rose); display: flex; align-items: center; gap: var(--sp-8);">
                    <i class="fa-solid fa-triangle-exclamation"></i> Excluir Pasta da Biblioteca
                </h2>
                <button class="btn-close-modal" id="btn-close-del-bin">&times;</button>
            </div>
            <div class="modal-body" style="font-size: var(--fs-12); color: var(--text-secondary); line-height: 1.5;">
                <p>Tem certeza de que deseja remover a pasta <b>"${escapeHtml(folderName)}"</b> da sua biblioteca?</p>
                <p style="font-size: var(--fs-11); color: var(--text-muted); background: rgba(255,255,255,0.03); padding: var(--sp-8); border-radius: 4px; border-left: 2px solid var(--accent); margin-top: var(--sp-10);">
                    <i class="fa-solid fa-circle-info" style="color: var(--accent);"></i> Esta ação remove apenas a pasta virtual do projeto. <b>Nenhum arquivo físico original no seu disco rígido será apagado.</b> Você pode desfazer a qualquer momento com <b>Ctrl + Z</b>.
                </p>
            </div>
            <div class="modal-footer" style="display: flex; justify-content: flex-end; gap: var(--sp-8); margin-top: var(--sp-16);">
                <button id="btn-cancel-del-bin" class="btn-outline">Cancelar</button>
                <button id="btn-confirm-del-bin" class="btn-primary" style="background: var(--color-rose); border-color: var(--color-rose);">Remover Pasta</button>
            </div>
        </div>
    `;
    targetDoc.body.appendChild(modal);

    const close = () => modal.remove();
    modal.querySelector("#btn-close-del-bin").onclick = close;
    modal.querySelector("#btn-cancel-del-bin").onclick = close;
    modal.querySelector("#btn-confirm-del-bin").onclick = () => {
        close();
        executeDeleteFolder(folderPath, folderName);
    };
}

export async function executeDeleteFolder(folderPath, folderName) {
    const projectId = getActiveProjectId();

    // Guarda os bins que saem do banco (o proprio e os descendentes) para o Ctrl+Z
    const binsRemovidos = (Array.isArray(window.projectBinsList) ? window.projectBinsList : [])
        .filter(b => b.path === folderPath || b.path.startsWith(folderPath + "/"))
        .map(b => ({ name: b.name, path: b.path, parent_path: b.parent_path, color: b.color }));

    libraryUndoStack.push({
        type: "delete_folder",
        folderPath,
        folderName,
        binsRemovidos,
        previousDeletedFolders: new Set(virtualDeletedFolders),
        previousEmptyFolders: new Set(virtualEmptyFolders),
        previousFolderMap: { ...virtualFolderMap },
        previousFolderColors: { ...virtualFolderColors }
    });

    virtualDeletedFolders.add(folderPath);
    virtualEmptyFolders.delete(folderPath);
    saveVirtualFoldersState(projectId);

    // Atualiza a árvore na hora, sem esperar a rede
    if (window.libraryInstance) window.libraryInstance.scheduleRenderMedia();

    if (typeof window.showToast === "function") {
        window.showToast(`Pasta "${folderName}" removida da biblioteca. Pressione Ctrl+Z para desfazer.`, "info");
    }

    // Persiste no banco: sem isso o bin voltava no proximo carregamento,
    // porque buildTree remonta a arvore a partir de media_bin.
    if (binsRemovidos.length > 0) {
        try {
            await CapIAuAPI.deleteProjectBin(projectId, folderPath, true);
            if (window.libraryInstance) await window.libraryInstance.reloadData();
        } catch (err) {
            console.error("Falha ao remover o bin no banco:", err);
            if (typeof window.showToast === "function") {
                window.showToast("Pasta oculta só nesta sessão: " + err.message, "warning");
            }
        }
    }
}

export function showFolderContextMenu(e, node, folderHeader) {
    e.preventDefault();
    e.stopPropagation();

    const targetDoc = folderHeader?.ownerDocument || document;
    const targetWin = targetDoc.defaultView || window;

    const oldMenus = targetDoc.querySelectorAll(".custom-context-menu");
    oldMenus.forEach(m => m.remove());

    const menu = targetDoc.createElement("div");
    menu.id = "custom-folder-context-menu";
    menu.className = "custom-context-menu folder-context-menu";

    // 1. Importar Mídias para esta Pasta
    const importItem = targetDoc.createElement("div");
    importItem.className = "menu-item";
    importItem.innerHTML = `<i class="fa-solid fa-cloud-arrow-up" style="color:var(--accent);"></i><span class="menu-item-text">Importar Mídias para esta Pasta...</span>`;
    importItem.addEventListener("click", async () => {
        menu.remove();
        showImportChoicesMenu(folderHeader, node.path);
    });
    menu.appendChild(importItem);

    // 2. Nova Subpasta
    const newSubfolderItem = targetDoc.createElement("div");
    newSubfolderItem.className = "menu-item";
    newSubfolderItem.innerHTML = `<i class="fa-solid fa-folder-plus" style="color:var(--color-violet);"></i><span class="menu-item-text">Nova Subpasta</span>`;
    newSubfolderItem.addEventListener("click", () => {
        menu.remove();
        promptCreateSubfolder(node.path);
    });
    menu.appendChild(newSubfolderItem);

    // 3. Abrir no Windows Explorer
    const explorerItem = targetDoc.createElement("div");
    explorerItem.className = "menu-item";
    explorerItem.innerHTML = `<i class="fa-solid fa-folder-open"></i><span class="menu-item-text">Abrir no Windows Explorer</span>`;
    explorerItem.addEventListener("click", async () => {
        menu.remove();
        try {
            await CapIAuAPI.openFolderInExplorer(node.path);
            if (typeof window.showToast === "function") window.showToast("Pasta aberta no Windows Explorer", "info");
        } catch (err) {
            if (typeof window.showToast === "function") window.showToast("Erro ao abrir Explorer: " + err.message, "error");
        }
    });
    menu.appendChild(explorerItem);

    // Separador
    const sep = targetDoc.createElement("div");
    sep.className = "menu-separator";
    menu.appendChild(sep);

    // 4. Definir Cor do Bin (Submenu)
    const colorMenuItem = targetDoc.createElement("div");
    colorMenuItem.className = "menu-item menu-item-has-submenu";
    colorMenuItem.innerHTML = `
        <i class="fa-solid fa-palette"></i>
        <span class="menu-item-text">Definir Cor do Bin</span>
        <i class="fa-solid fa-chevron-right menu-item-chevron"></i>
        <div class="menu-submenu"></div>
    `;
    const colorSubmenu = colorMenuItem.querySelector(".menu-submenu");
    const BIN_COLORS = [
        { name: "Padrão (Violeta)", hex: "#8b5cf6" },
        { name: "Ciano", hex: "#06b6d4" },
        { name: "Esmeralda", hex: "#10b981" },
        { name: "Âmbar / Amarelo", hex: "#f59e0b" },
        { name: "Rosa / Rose", hex: "#f43f5e" },
        { name: "Azul Céu", hex: "#38bdf8" },
        { name: "Cinza Neutro", hex: "#94a3b8" },
    ];
    BIN_COLORS.forEach(c => {
        const sub = targetDoc.createElement("div");
        sub.className = "menu-item";
        sub.innerHTML = `
            <span style="display:inline-block; width:10px; height:10px; border-radius:50%; background:${c.hex}; margin-right:var(--sp-8);"></span>
            <span class="menu-item-text">${c.name}</span>
        `;
        sub.addEventListener("click", (ev) => {
            ev.stopPropagation();
            menu.remove();
            setBinColor(node.path, c.hex);
        });
        colorSubmenu.appendChild(sub);
    });
    menu.appendChild(colorMenuItem);

    // 5. Renomear Pasta
    if (node.path !== "root") {
        const renameFolderItem = targetDoc.createElement("div");
        renameFolderItem.className = "menu-item";
        renameFolderItem.innerHTML = `<i class="fa-solid fa-pen-to-square"></i><span class="menu-item-text">Renomear Pasta</span>`;
        renameFolderItem.addEventListener("click", () => {
            menu.remove();
            promptRenameFolder(node.path, node.name);
        });
        menu.appendChild(renameFolderItem);

        // Separador
        const sep2 = targetDoc.createElement("div");
        sep2.className = "menu-separator";
        menu.appendChild(sep2);

        // 6. Excluir Pasta da Biblioteca
        const deleteFolderItem = targetDoc.createElement("div");
        deleteFolderItem.className = "menu-item menu-item-destructive";
        deleteFolderItem.innerHTML = `<i class="fa-solid fa-trash"></i><span class="menu-item-text">Excluir Pasta da Biblioteca</span>`;
        deleteFolderItem.addEventListener("click", () => {
            menu.remove();
            confirmDeleteVirtualFolder(node.path, node.name);
        });
        menu.appendChild(deleteFolderItem);
    }

    targetDoc.body.appendChild(menu);

    // Posicionamento
    const menuRect = menu.getBoundingClientRect();
    const menuWidth = menuRect.width || 220;
    const menuHeight = menuRect.height || 260;

    let posX = e.clientX;
    let posY = e.clientY;

    if (posX + menuWidth > targetWin.innerWidth - 10) {
        posX = targetWin.innerWidth - menuWidth - 10;
        if (colorSubmenu) colorSubmenu.classList.add("submenu-left");
    }
    if (posY + menuHeight > targetWin.innerHeight - 10) {
        posY = Math.max(10, targetWin.innerHeight - menuHeight - 10);
    }

    menu.style.left = `${Math.max(10, posX)}px`;
    menu.style.top = `${Math.max(10, posY)}px`;

    const closeHandler = (ev) => {
        if (!menu.contains(ev.target)) {
            menu.remove();
            cleanup();
        }
    };
    const keyHandler = (ev) => {
        if (ev.key === "Escape") {
            menu.remove();
            cleanup();
        }
    };
    const cleanup = () => {
        targetDoc.removeEventListener("pointerdown", closeHandler, true);
        targetDoc.removeEventListener("keydown", keyHandler, true);
    };
    setTimeout(() => {
        targetDoc.addEventListener("pointerdown", closeHandler, true);
        targetDoc.addEventListener("keydown", keyHandler, true);
    }, 10);
}
// ── MODAIS DE ORGANIZAÇÃO, METADADOS E RELINK ───────────────────────────

export function promptFolderImportTarget(folderName, targetFolderPath, onChoice) {
    const targetDoc = (window.popoutWindows?.["sidebar-left"]?.document && !window.popoutWindows["sidebar-left"].closed) ? window.popoutWindows["sidebar-left"].document : (document.querySelector("#sidebar-left")?.ownerDocument || document);
    const modal = targetDoc.createElement("div");
    modal.className = "modal-overlay";
    modal.style.display = "flex";
    const currentDisplayName = (!targetFolderPath || targetFolderPath === "root") ? "Raiz da Biblioteca" : targetFolderPath.replace(/^root\/?/, "");

    modal.innerHTML = `
        <div class="modal-content glassmorphism" style="max-width: 440px; padding: var(--sp-20);">
            <div class="modal-header" style="margin-bottom: var(--sp-14);">
                <h2 style="font-size: var(--fs-14); color: var(--text-primary); display: flex; align-items: center; gap: var(--sp-8);">
                    <i class="fa-solid fa-folder-tree" style="color: var(--accent);"></i> Importação de Pasta
                </h2>
                <button class="btn-close-modal" id="btn-close-import-choice">&times;</button>
            </div>
            <div class="modal-body" style="font-size: var(--fs-12); color: var(--text-secondary); line-height: 1.5;">
                <p>Como você deseja organizar os arquivos da pasta <b>"${escapeHtml(folderName)}"</b> na biblioteca?</p>
                <div style="display: flex; flex-direction: column; gap: var(--sp-10); margin-top: var(--sp-14);">
                    <button id="btn-choice-create-bin" class="btn-primary" style="padding: var(--sp-10) var(--sp-14); display: flex; align-items: center; gap: var(--sp-10); text-align: left; background: var(--t-tint-3, rgba(139, 92, 246, 0.2)); border: 1px solid var(--t-line-strong, rgba(139, 92, 246, 0.5)); color: #fff; cursor: pointer; border-radius: 6px;">
                        <i class="fa-solid fa-folder-plus" style="font-size: var(--fs-16); color: var(--color-violet);"></i>
                        <div>
                            <div style="font-weight: 700;">Criar Bin "${escapeHtml(folderName)}"</div>
                            <div style="font-size: var(--fs-10); color: var(--text-muted);">Cria uma pasta virtual dedicada na biblioteca</div>
                        </div>
                    </button>
                    <button id="btn-choice-current-folder" class="btn-secondary" style="padding: var(--sp-10) var(--sp-14); display: flex; align-items: center; gap: var(--sp-10); text-align: left; background: rgba(255, 255, 255, 0.05); border: 1px solid var(--border-glass); color: #fff; cursor: pointer; border-radius: 6px;">
                        <i class="fa-solid fa-folder-open" style="font-size: var(--fs-16); color: var(--accent);"></i>
                        <div>
                            <div style="font-weight: 700;">Importar na Pasta Atual (${escapeHtml(currentDisplayName)})</div>
                            <div style="font-size: var(--fs-10); color: var(--text-muted);">Coloca as mídias diretamente na pasta selecionada</div>
                        </div>
                    </button>
                </div>
            </div>
            <div class="modal-footer" style="display: flex; justify-content: flex-end; margin-top: var(--sp-16);">
                <button id="btn-cancel-import-choice" class="btn-outline">Cancelar</button>
            </div>
        </div>
    `;
    targetDoc.body.appendChild(modal);

    const close = () => modal.remove();
    modal.querySelector("#btn-close-import-choice").onclick = close;
    modal.querySelector("#btn-cancel-import-choice").onclick = close;

    modal.querySelector("#btn-choice-create-bin").onclick = () => {
        close();
        const newBinPath = (!targetFolderPath || targetFolderPath === "root")
            ? `root/${folderName}`
            : `${targetFolderPath}/${folderName}`;
        onChoice(newBinPath, true);
    };

    modal.querySelector("#btn-choice-current-folder").onclick = () => {
        close();
        onChoice(targetFolderPath || "root", false);
    };
}

export function promptMoveMediaToBin(item, mediaType = "video") {
    const targetDoc = (window.popoutWindows?.["sidebar-left"]?.document && !window.popoutWindows["sidebar-left"].closed) ? window.popoutWindows["sidebar-left"].document : (document.querySelector("#sidebar-left")?.ownerDocument || document);
    const projectId = getActiveProjectId();
    const modal = targetDoc.createElement("div");
    modal.className = "modal-overlay";
    modal.style.display = "flex";

    // Coleta todas as pastas virtuais disponíveis
    const binsSet = new Set(["root"]);
    if (Array.isArray(window.projectBinsList)) {
        window.projectBinsList.forEach(b => binsSet.add(b.path));
    }
    virtualEmptyFolders.forEach(p => binsSet.add(p));
    (STATE.allVideos || []).forEach(v => { if (v.virtual_folder) binsSet.add(v.virtual_folder); });
    (STATE.allPhotos || []).forEach(p => { if (p.virtual_folder) binsSet.add(p.virtual_folder); });

    const currentBin = getItemVirtualFolder(item);
    const binOptions = Array.from(binsSet).sort().map(binPath => {
        const isSelected = binPath === currentBin ? "selected" : "";
        const label = binPath === "root" ? "📁 Biblioteca (Raiz)" : `📁 ${binPath.replace(/^root\/?/, "")}`;
        return `<option value="${escapeHtml(binPath)}" ${isSelected}>${escapeHtml(label)}</option>`;
    }).join("");

    modal.innerHTML = `
        <div class="modal-content glassmorphism" style="max-width: 400px; padding: var(--sp-18);">
            <div class="modal-header" style="margin-bottom: var(--sp-12);">
                <h2 style="font-size: var(--fs-14); color: var(--text-primary); display: flex; align-items: center; gap: var(--sp-8);">
                    <i class="fa-solid fa-folder-tree" style="color: var(--color-violet);"></i> Mover Mídia para Bin
                </h2>
                <button class="btn-close-modal" id="btn-close-move-bin">&times;</button>
            </div>
            <div class="modal-body" style="font-size: var(--fs-11); color: var(--text-secondary);">
                <div style="margin-bottom: var(--sp-8); font-weight: 600; color: #fff; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
                    Mídia: ${escapeHtml(item.filename || item.title || `Item #${item.id}`)}
                </div>
                <label style="display: block; margin-bottom: var(--sp-6);">Selecione o Bin de Destino:</label>
                <div class="dropdown-wrapper" style="height: 32px; padding: 0 var(--sp-10); margin-bottom: var(--sp-10); display: flex; align-items: center;">
                    <select id="select-target-bin" style="background: transparent; border: none; outline: none; color: #fff; font-size: var(--fs-11); width: 100%; cursor: pointer;">
                        ${binOptions}
                        <option value="__new__">+ Criar Novo Bin...</option>
                    </select>
                </div>
                <div id="new-bin-container" style="display: none; margin-top: var(--sp-6);">
                    <label style="display: block; margin-bottom: var(--sp-4);">Nome da Nova Pasta:</label>
                    <input type="text" id="input-new-bin-name" placeholder="Ex: Cenas Externas" style="width: 100%; box-sizing: border-box; background: rgba(0,0,0,0.3); border: 1px solid var(--border-glass); padding: var(--sp-6) var(--sp-10); border-radius: 4px; color: #fff; font-size: var(--fs-11);">
                </div>
            </div>
            <div class="modal-footer" style="display: flex; justify-content: flex-end; gap: var(--sp-8); margin-top: var(--sp-14);">
                <button id="btn-cancel-move-bin" class="btn-outline">Cancelar</button>
                <button id="btn-confirm-move-bin" class="btn-primary">Mover Mídia</button>
            </div>
        </div>
    `;
    targetDoc.body.appendChild(modal);

    const close = () => modal.remove();
    modal.querySelector("#btn-close-move-bin").onclick = close;
    modal.querySelector("#btn-cancel-move-bin").onclick = close;

    const selectEl = modal.querySelector("#select-target-bin");
    const newBinContainer = modal.querySelector("#new-bin-container");
    const newBinInput = modal.querySelector("#input-new-bin-name");

    selectEl.addEventListener("change", () => {
        if (selectEl.value === "__new__") {
            newBinContainer.style.display = "block";
            newBinInput.focus();
        } else {
            newBinContainer.style.display = "none";
        }
    });

    modal.querySelector("#btn-confirm-move-bin").onclick = async () => {
        let targetFolder = selectEl.value;
        if (targetFolder === "__new__") {
            const name = newBinInput.value.trim();
            if (!name) {
                alert("Por favor, informe o nome da nova pasta.");
                return;
            }
            targetFolder = `root/${name}`;
            await CapIAuAPI.createProjectBin(projectId, name, targetFolder, "root");
            virtualEmptyFolders.add(targetFolder);
        }
        close();

        try {
            await CapIAuAPI.moveMediaToBin(mediaType, item.id, targetFolder);
            item.virtual_folder = targetFolder;
            virtualFolderMap[mediaFolderKey(item)] = targetFolder;
            saveVirtualFoldersState(projectId);

            if (window.libraryInstance) await window.libraryInstance.reloadData();
            if (typeof window.showToast === "function") {
                const displayName = targetFolder === "root" ? "Biblioteca (Raiz)" : targetFolder.replace(/^root\/?/, "");
                window.showToast(`Mídia movida para "${displayName}"!`, "success");
            }
        } catch (err) {
            if (typeof window.showToast === "function") window.showToast("Erro ao mover mídia: " + err.message, "error");
        }
    };
}

export function promptEditMediaMetadata(item, mediaType = "video") {
    const targetDoc = (window.popoutWindows?.["sidebar-left"]?.document && !window.popoutWindows["sidebar-left"].closed) ? window.popoutWindows["sidebar-left"].document : (document.querySelector("#sidebar-left")?.ownerDocument || document);
    const modal = targetDoc.createElement("div");
    modal.className = "modal-overlay";
    modal.style.display = "flex";

    const currentTitle = item.title || "";
    const currentCat = (item.category || "unknown").toLowerCase();
    const currentRecAt = item.recorded_at ? item.recorded_at.replace(" ", "T").substring(0, 19) : "";
    const currentDesc = item.description || "";
    const currentSummary = item.summary || "";
    const currentTags = Array.isArray(item.tags) ? item.tags.join(", ") : (item.tags || "");
    const currentVFolder = item.virtual_folder || "root";

    const catOptions = Object.entries(CATEGORY_LABELS).map(([k, label]) => {
        const isSel = k.toLowerCase() === currentCat ? "selected" : "";
        return `<option value="${k}" ${isSel}>${escapeHtml(label)}</option>`;
    }).join("");

    modal.innerHTML = `
        <div class="modal-content glassmorphism" style="max-width: 480px; padding: var(--sp-20); max-height: 90vh; overflow-y: auto;">
            <div class="modal-header" style="margin-bottom: var(--sp-14);">
                <h2 style="font-size: var(--fs-14); color: var(--text-primary); display: flex; align-items: center; gap: var(--sp-8);">
                    <i class="fa-solid fa-pen-to-square" style="color: var(--color-gold);"></i> Editar Metadados da Mídia
                </h2>
                <button class="btn-close-modal" id="btn-close-edit-meta">&times;</button>
            </div>
            <div class="modal-body" style="font-size: var(--fs-11); color: var(--text-secondary); display: flex; flex-direction: column; gap: var(--sp-10);">
                <div style="font-size: var(--fs-10); color: var(--text-muted); background: rgba(255,255,255,0.03); padding: var(--sp-6) var(--sp-8); border-radius: 4px; word-break: break-all;">
                    <strong>Arquivo:</strong> ${escapeHtml(item.filename || "")}<br>
                    <strong>Caminho Real:</strong> ${escapeHtml(item.filepath || "")}
                </div>
                <div>
                    <label style="display: block; margin-bottom: var(--sp-4); font-weight: 600; color: #fff;">Título Editorial:</label>
                    <input type="text" id="meta-title" value="${escapeHtml(currentTitle)}" placeholder="Ex: Entrevista com Diretora" style="width: 100%; box-sizing: border-box; background: rgba(0,0,0,0.3); border: 1px solid var(--border-glass); padding: var(--sp-6) var(--sp-10); border-radius: 4px; color: #fff; font-size: var(--fs-11);">
                </div>
                <div style="display: flex; gap: var(--sp-10);">
                    <div style="flex: 1;">
                        <label style="display: block; margin-bottom: var(--sp-4); font-weight: 600; color: #fff;">Categoria de Triagem:</label>
                        <div class="dropdown-wrapper" style="height: 30px; padding: 0 var(--sp-8); display: flex; align-items: center;">
                            <select id="meta-category" style="background: transparent; border: none; outline: none; color: #fff; font-size: var(--fs-11); width: 100%; cursor: pointer;">
                                <option value="">Sem Categoria</option>
                                ${catOptions}
                            </select>
                        </div>
                    </div>
                    <div style="flex: 1;">
                        <label style="display: block; margin-bottom: var(--sp-4); font-weight: 600; color: #fff;" title="Quando o arquivo original foi gravado. Fica guardada no projeto e vale mesmo com o HD dos originais desligado.">Data de gravação (do original):</label>
                        <input type="datetime-local" id="meta-recorded-at" value="${escapeHtml(currentRecAt)}" style="width: 100%; box-sizing: border-box; background: rgba(0,0,0,0.3); border: 1px solid var(--border-glass); padding: var(--sp-4) var(--sp-8); border-radius: 4px; color: #fff; font-size: var(--fs-11);">
                    </div>
                </div>
                <div>
                    <label style="display: block; margin-bottom: var(--sp-4); font-weight: 600; color: #fff;">Pasta Virtual (Bin):</label>
                    <input type="text" id="meta-vfolder" value="${escapeHtml(currentVFolder)}" placeholder="root ou root/Subpasta" style="width: 100%; box-sizing: border-box; background: rgba(0,0,0,0.3); border: 1px solid var(--border-glass); padding: var(--sp-6) var(--sp-10); border-radius: 4px; color: #fff; font-size: var(--fs-11);">
                </div>
                <div>
                    <label style="display: block; margin-bottom: var(--sp-4); font-weight: 600; color: #fff;">Resumo / Destaque:</label>
                    <input type="text" id="meta-summary" value="${escapeHtml(currentSummary)}" placeholder="Síntese curta da ação ou depoimento" style="width: 100%; box-sizing: border-box; background: rgba(0,0,0,0.3); border: 1px solid var(--border-glass); padding: var(--sp-6) var(--sp-10); border-radius: 4px; color: #fff; font-size: var(--fs-11);">
                </div>
                <div>
                    <label style="display: block; margin-bottom: var(--sp-4); font-weight: 600; color: #fff;">Descrição Detalhada:</label>
                    <textarea id="meta-description" rows="3" placeholder="Descrição visual e contextual completa..." style="width: 100%; box-sizing: border-box; background: rgba(0,0,0,0.3); border: 1px solid var(--border-glass); padding: var(--sp-6) var(--sp-10); border-radius: 4px; color: #fff; font-size: var(--fs-11); resize: vertical;">${escapeHtml(currentDesc)}</textarea>
                </div>
                <div>
                    <label style="display: block; margin-bottom: var(--sp-4); font-weight: 600; color: #fff;">Tags (separadas por vírgula):</label>
                    <input type="text" id="meta-tags" value="${escapeHtml(currentTags)}" placeholder="ex: externa, drone, luciana, por do sol" style="width: 100%; box-sizing: border-box; background: rgba(0,0,0,0.3); border: 1px solid var(--border-glass); padding: var(--sp-6) var(--sp-10); border-radius: 4px; color: #fff; font-size: var(--fs-11);">
                </div>
            </div>
            <div class="modal-footer" style="display: flex; justify-content: flex-end; gap: var(--sp-8); margin-top: var(--sp-16);">
                <button id="btn-cancel-edit-meta" class="btn-outline">Cancelar</button>
                <button id="btn-confirm-edit-meta" class="btn-primary">Salvar Metadados</button>
            </div>
        </div>
    `;
    targetDoc.body.appendChild(modal);

    const close = () => modal.remove();
    modal.querySelector("#btn-close-edit-meta").onclick = close;
    modal.querySelector("#btn-cancel-edit-meta").onclick = close;

    modal.querySelector("#btn-confirm-edit-meta").onclick = async () => {
        const titleVal = modal.querySelector("#meta-title").value.trim();
        const catVal = modal.querySelector("#meta-category").value;
        const recAtVal = modal.querySelector("#meta-recorded-at").value;
        const vFolderVal = modal.querySelector("#meta-vfolder").value.trim() || "root";
        const sumVal = modal.querySelector("#meta-summary").value.trim();
        const descVal = modal.querySelector("#meta-description").value.trim();
        const tagsRaw = modal.querySelector("#meta-tags").value;
        const tagsList = tagsRaw.split(",").map(t => t.trim()).filter(Boolean);

        const payload = {
            title: titleVal,
            category: catVal || null,
            recorded_at: recAtVal ? recAtVal.replace("T", " ") : null,
            virtual_folder: vFolderVal,
            summary: sumVal,
            description: descVal,
            tags: tagsList
        };

        close();
        try {
            const res = await CapIAuAPI.updateMediaMetadata(mediaType, item.id, payload);
            if (res && res.media) {
                Object.assign(item, res.media);
            }
            if (window.libraryInstance) await window.libraryInstance.reloadData();
            if (typeof window.showToast === "function") {
                window.showToast("Metadados atualizados com sucesso!", "success");
            }
        } catch (err) {
            if (typeof window.showToast === "function") window.showToast("Erro ao salvar metadados: " + err.message, "error");
        }
    };
}

export function promptRelinkMediaDialog(prefillFolder = "") {
    const targetDoc = (window.popoutWindows?.["sidebar-left"]?.document && !window.popoutWindows["sidebar-left"].closed) ? window.popoutWindows["sidebar-left"].document : (document.querySelector("#sidebar-left")?.ownerDocument || document);
    const projectId = getActiveProjectId();
    const modal = targetDoc.createElement("div");
    modal.className = "modal-overlay";
    modal.style.display = "flex";

    modal.innerHTML = `
        <div class="modal-content glassmorphism" style="max-width: 480px; padding: var(--sp-20);">
            <div class="modal-header" style="margin-bottom: var(--sp-14);">
                <h2 style="font-size: var(--fs-14); color: var(--text-primary); display: flex; align-items: center; gap: var(--sp-8);">
                    <i class="fa-solid fa-link" style="color: var(--accent);"></i> Relincar Mídias / Buscar no Disco
                </h2>
                <button class="btn-close-modal" id="btn-close-relink">&times;</button>
            </div>
            <div class="modal-body" style="font-size: var(--fs-11); color: var(--text-secondary); line-height: 1.5; display: flex; flex-direction: column; gap: var(--sp-10);">
                <p>Se você trocou de computador ou moveu a pasta de arquivos, aponte a pasta raiz onde as gravações estão agora. O Talho fará uma <b>busca inteligente recursiva em todas as subpastas</b>, reconciliando os arquivos pelo nome e hash sem perder suas decupagens.</p>
                <div>
                    <label style="display: block; margin-bottom: var(--sp-4); font-weight: 600; color: #fff;">Pasta Raiz de Busca:</label>
                    <div style="display: flex; gap: var(--sp-6);">
                        <input type="text" id="relink-folder-input" value="${escapeHtml(prefillFolder)}" placeholder="Ex: D:/MeusProjetos/Gravacoes" style="flex: 1; box-sizing: border-box; background: rgba(0,0,0,0.3); border: 1px solid var(--border-glass); padding: var(--sp-6) var(--sp-10); border-radius: 4px; color: #fff; font-size: var(--fs-11);">
                        <button id="btn-browse-relink" class="btn-secondary" style="font-size: var(--fs-11); padding: 0 var(--sp-12); cursor: pointer;">
                            <i class="fa-solid fa-folder-open"></i> Procurar...
                        </button>
                    </div>
                </div>
                <div id="relink-status-feedback" style="display: none; padding: var(--sp-8); border-radius: 4px; background: rgba(0,0,0,0.25); border: 1px solid var(--border-glass); font-size: var(--fs-11);">
                </div>
            </div>
            <div class="modal-footer" style="display: flex; justify-content: flex-end; gap: var(--sp-8); margin-top: var(--sp-16);">
                <button id="btn-cancel-relink" class="btn-outline">Cancelar</button>
                <button id="btn-start-relink" class="btn-primary" style="display: flex; align-items: center; gap: var(--sp-6);">
                    <i class="fa-solid fa-arrows-rotate"></i> Iniciar Relink Recursivo
                </button>
            </div>
        </div>
    `;
    targetDoc.body.appendChild(modal);

    const close = () => modal.remove();
    modal.querySelector("#btn-close-relink").onclick = close;
    modal.querySelector("#btn-cancel-relink").onclick = close;

    const input = modal.querySelector("#relink-folder-input");
    const browseBtn = modal.querySelector("#btn-browse-relink");
    const startBtn = modal.querySelector("#btn-start-relink");
    const statusBox = modal.querySelector("#relink-status-feedback");

    browseBtn.onclick = async () => {
        try {
            const res = await CapIAuAPI.selectFolder();
            if (res && res.path) {
                input.value = res.path;
            }
        } catch (err) {
            console.error("Erro ao selecionar pasta:", err);
        }
    };

    startBtn.onclick = async () => {
        const folder = input.value.trim();
        if (!folder) {
            alert("Informe o caminho da pasta para busca.");
            return;
        }

        startBtn.disabled = true;
        startBtn.innerHTML = `<i class="fa-solid fa-circle-notch fa-spin"></i> Buscando arquivos...`;
        statusBox.style.display = "block";
        statusBox.innerHTML = `<div style="color: var(--accent);"><i class="fa-solid fa-magnifying-glass fa-spin"></i> Escaneando pasta e subpastas...</div>`;

        try {
            const res = await CapIAuAPI.relinkProjectMedia(projectId, folder);
            const relinked = res.relinked_count || 0;
            const alreadyConnected = res.already_connected_count || 0;
            const stillMissing = res.still_missing_count || 0;

            statusBox.innerHTML = `
                <div style="color: var(--color-emerald); font-weight: 600; margin-bottom: var(--sp-4);">
                    <i class="fa-solid fa-circle-check"></i> Varredura de Relink Concluída!
                </div>
                <div style="color: #fff;">
                    • <b>${relinked}</b> mídias reconectadas com sucesso.<br>
                    • <b>${alreadyConnected}</b> mídias já estavam com caminho válido.<br>
                    • <b>${stillMissing}</b> mídias continuam não encontradas no disco.
                </div>
            `;
            startBtn.innerHTML = `<i class="fa-solid fa-check"></i> Concluído`;

            if (window.libraryInstance) await window.libraryInstance.reloadData();
            if (window.timelineRenderer) window.timelineRenderer.requestRedraw();
            if (typeof window.showToast === "function") {
                window.showToast(`${relinked} arquivo(s) reconectado(s)!`, "success");
            }
        } catch (err) {
            statusBox.innerHTML = `<div style="color: var(--color-rose);"><i class="fa-solid fa-triangle-exclamation"></i> Erro ao relincar: ${escapeHtml(err.message)}</div>`;
            startBtn.disabled = false;
            startBtn.innerHTML = `<i class="fa-solid fa-arrows-rotate"></i> Tentar Novamente`;
        }
    };
}

export async function handleDropToFolder(e, targetFolderPath) {
    const dataCapiau = e.dataTransfer.getData("application/x-capiau-media");
    const projectId = getActiveProjectId();

    // 0. Se for um Smart Bin de temas IA: "smart_bins_root/temas_ia/<binId>"
    if (dataCapiau && targetFolderPath && targetFolderPath.startsWith("smart_bins_root/temas_ia/")) {
        try {
            const parsed = JSON.parse(dataCapiau);
            if (parsed && parsed.id) {
                const kind = parsed.type === "photo" ? "photo" : "video";
                const binId = targetFolderPath.replace("smart_bins_root/temas_ia/", "");
                const binObj = SMART_BINS_TAXONOMY.find(b => b.id === binId) || { label: binId };
                const list = kind === "photo" ? (STATE.allPhotos || []) : (STATE.allVideos || []);
                const item = list.find(m => m.id === parsed.id) || parsed;
                setMediaManualSmartBin(item, binId, projectId);
                if (window.libraryInstance) await window.libraryInstance.reloadData();
                if (typeof window.showToast === "function") {
                    window.showToast(`Mídia movida para Smart Bin "${binObj.label}"!`, "success");
                }
                return;
            }
        } catch (err) {}
    }

    // 1. Mover item existente internamente na biblioteca
    if (dataCapiau) {
        try {
            const parsed = JSON.parse(dataCapiau);
            if (parsed && parsed.id) {
                const isMatte = parsed.kind === "color_matte" || parsed.is_matte || parsed.type === "color_matte";
                const isSub = parsed.is_subclip || parsed.kind === "subclip";
                const kind = isMatte ? "color_matte" : (isSub ? "subclip" : (parsed.type === "photo" ? "photo" : "video"));
                virtualDeletedFolders.delete(targetFolderPath);
                virtualFolderMap[`${kind}:${parsed.id}`] = targetFolderPath;
                saveVirtualFoldersState(projectId);

                if (isMatte) {
                    const mattes = loadColorMattes(projectId);
                    const targetMatte = mattes.find(m => String(m.id) === String(parsed.id));
                    if (targetMatte) {
                        targetMatte.virtual_folder = targetFolderPath;
                        saveColorMattes(projectId, mattes);
                    }
                    if (window.libraryInstance) await window.libraryInstance.reloadData();
                    if (typeof window.showToast === "function") {
                        window.showToast("Cor sólida movida para a pasta.", "success");
                    }
                    return;
                }

                if (isSub) {
                    const subclips = getProjectSubclips(projectId);
                    const targetSubclip = subclips.find(s => String(s.id) === String(parsed.id));
                    if (targetSubclip) {
                        targetSubclip.virtual_folder = targetFolderPath;
                        saveVirtualSubclipsState(projectId);
                    }
                    if (window.libraryInstance) await window.libraryInstance.reloadData();
                    if (typeof window.showToast === "function") {
                        window.showToast("Subclipe movido para a pasta.", "success");
                    }
                    return;
                }

                // Persiste no banco: antes o move so existia no localStorage e
                // era perdido em outra maquina ou apos limpar o navegador.
                try {
                    await CapIAuAPI.moveMediaToBin(kind, parsed.id, targetFolderPath);
                    const list = kind === "photo" ? (STATE.allPhotos || []) : (STATE.allVideos || []);
                    const moved = list.find(m => m.id === parsed.id);
                    if (moved) moved.virtual_folder = targetFolderPath;
                } catch (apiErr) {
                    console.error("Falha ao persistir o move da mídia:", apiErr);
                    if (typeof window.showToast === "function") {
                        window.showToast("Mídia movida só nesta sessão: " + apiErr.message, "warning");
                    }
                }

                if (window.libraryInstance) await window.libraryInstance.reloadData();
                if (typeof window.showToast === "function") {
                    window.showToast("Mídia movida para a pasta.", "success");
                }
                return;
            }
        } catch (err) {}
    }

    // 2. Arquivos físicos soltos do Windows Explorer
    const files = e.dataTransfer.files;
    if (files && files.length > 0) {
        // Verifica se temos caminhos de disco direto (ex: Electron ou navegadores com file.path)
        const directPaths = [];
        for (let i = 0; i < files.length; i++) {
            if (files[i].path) {
                directPaths.push(files[i].path.replace(/\\/g, "/"));
            }
        }

        if (directPaths.length > 0 && directPaths.length === files.length) {
            try {
                if (typeof window.showToast === "function") {
                    window.showToast(`Importando ${directPaths.length} mídia(s) in-place...`, "info");
                }
                const res = await CapIAuAPI.triggerExternalFilesIngest(directPaths, projectId);
                if (res && res.status === "success") {
                    if (targetFolderPath && targetFolderPath !== "root") {
                        virtualDeletedFolders.delete(targetFolderPath);
                        virtualEmptyFolders.add(targetFolderPath);
                        saveVirtualFoldersState(projectId);
                    }
                    if (typeof window.showToast === "function") {
                        window.showToast(`${directPaths.length} mídia(s) vinculada(s) com sucesso!`, "success");
                    }
                    if (window.libraryInstance) await window.libraryInstance.reloadData();
                    if (typeof window.openTasksDrawerAndSwitchTab === "function") {
                        window.openTasksDrawerAndSwitchTab();
                    }
                }
                return;
            } catch (err) {
                console.error("[DragDrop] Ingestão in-place falhou:", err);
            }
        }

        const formData = new FormData();
        formData.append("project_id", projectId);
        let validFileCount = 0;
        for (let i = 0; i < files.length; i++) {
            formData.append("files", files[i]);
            validFileCount++;
        }

        if (validFileCount > 0) {
            try {
                if (typeof window.showToast === "function") {
                    window.showToast(`Importando ${validFileCount} arquivo(s)...`, "info");
                }
                const res = await fetch("/api/ingest/upload-files", {
                    method: "POST",
                    body: formData
                });
                const data = await res.json();
                if (data.status === "success") {
                    if (targetFolderPath && targetFolderPath !== "root") {
                        virtualDeletedFolders.delete(targetFolderPath);
                        virtualEmptyFolders.add(targetFolderPath);
                        saveVirtualFoldersState(projectId);
                    }
                    if (typeof window.showToast === "function") {
                        window.showToast(`${data.count || validFileCount} arquivo(s) importado(s) com sucesso!`, "success");
                    }
                    if (window.libraryInstance) await window.libraryInstance.reloadData();
                    if (typeof window.openTasksDrawerAndSwitchTab === "function") {
                        window.openTasksDrawerAndSwitchTab();
                    }
                }
            } catch (err) {
                if (typeof window.showToast === "function") {
                    window.showToast("Erro ao importar arquivos arrastados: " + err.message, "error");
                }
            }
            return;
        }
    }

    // 3. Pastas virtuais arrastadas
    const items = e.dataTransfer.items;
    if (items && items.length > 0) {
        let folderCount = 0;
        for (let i = 0; i < items.length; i++) {
            const entry = items[i].webkitGetAsEntry ? items[i].webkitGetAsEntry() : null;
            if (entry && entry.isDirectory) {
                const subfolderPath = targetFolderPath === "root" ? `root/${entry.name}` : `${targetFolderPath}/${entry.name}`;
                virtualDeletedFolders.delete(subfolderPath);
                virtualEmptyFolders.add(subfolderPath);
                folderCount++;
            }
        }
        if (folderCount > 0) {
            saveVirtualFoldersState(projectId);
            if (window.libraryInstance) window.libraryInstance.reloadData();
            if (typeof window.showToast === "function") {
                window.showToast(`${folderCount} pasta(s) vinculada(s) à biblioteca!`, "success");
            }
        }
    }
}

export function initColorMatteModal() {
    const btnNewMatte = document.getElementById("btn-new-color-matte");
    const modal = document.getElementById("modal-new-color-matte");
    if (!modal) return;

    const btnClose = document.getElementById("btn-close-color-matte-modal");
    const btnCancel = document.getElementById("btn-cancel-color-matte");
    const btnConfirm = document.getElementById("btn-confirm-color-matte");
    const colorPicker = document.getElementById("color-matte-picker");
    const colorHex = document.getElementById("color-matte-hex");
    const colorNameInput = document.getElementById("color-matte-name");
    const durationInput = document.getElementById("color-matte-duration");
    const previewSwatch = document.getElementById("color-matte-preview");
    const presetBtns = modal.querySelectorAll(".matte-preset-btn");

    function updateColor(hex, label = null) {
        let cleanHex = String(hex || "#000000").trim();
        if (!cleanHex.startsWith("#")) cleanHex = "#" + cleanHex;
        if (/^#[0-9a-fA-F]{6}$/i.test(cleanHex)) {
            if (colorPicker) colorPicker.value = cleanHex;
            if (colorHex) colorHex.value = cleanHex;
            if (previewSwatch) previewSwatch.style.backgroundColor = cleanHex;
            if (label && colorNameInput) {
                colorNameInput.value = label;
            } else if (colorNameInput && (!colorNameInput.value || colorNameInput.value === "Preto" || colorNameInput.value === "Branco" || colorNameInput.value === "Verde Chroma" || colorNameInput.value === "Azul Chroma")) {
                const preset = COLOR_MATTE_PRESETS.find(p => p.color.toLowerCase() === cleanHex.toLowerCase());
                colorNameInput.value = preset ? preset.label : `Cor (${cleanHex})`;
            }
        }
    }

    presetBtns.forEach(btn => {
        btn.addEventListener("click", () => {
            const c = btn.getAttribute("data-color");
            const l = btn.getAttribute("data-label");
            if (c) updateColor(c, l);
        });
    });

    if (colorPicker) {
        colorPicker.addEventListener("input", (e) => {
            updateColor(e.target.value);
        });
    }

    if (colorHex) {
        colorHex.addEventListener("input", (e) => {
            const val = e.target.value.trim();
            if (/^#[0-9a-fA-F]{6}$/i.test(val)) {
                updateColor(val);
            }
        });
    }

    function openModal() {
        modal.style.display = "flex";
        updateColor("#000000", "Preto");
        if (durationInput) durationInput.value = "5.0";
    }

    function closeModal() {
        modal.style.display = "none";
    }

    if (btnNewMatte && !btnNewMatte._hasColorMatteListener) {
        btnNewMatte._hasColorMatteListener = true;
        btnNewMatte.addEventListener("click", openModal);
    }
    if (btnClose && !btnClose._hasColorMatteListener) {
        btnClose._hasColorMatteListener = true;
        btnClose.addEventListener("click", closeModal);
    }
    if (btnCancel && !btnCancel._hasColorMatteListener) {
        btnCancel._hasColorMatteListener = true;
        btnCancel.addEventListener("click", closeModal);
    }

    if (!modal._hasBackdropListener) {
        modal._hasBackdropListener = true;
        modal.addEventListener("click", (e) => {
            if (e.target === modal) closeModal();
        });
    }

    if (btnConfirm && !btnConfirm._hasColorMatteListener) {
        btnConfirm._hasColorMatteListener = true;
        btnConfirm.addEventListener("click", () => {
            const color = (colorPicker ? colorPicker.value : (colorHex ? colorHex.value : "#000000")).toLowerCase();
            const name = (colorNameInput && colorNameInput.value.trim()) || "Cor Sólida";
            const dur = Math.max(0.1, Number(durationInput ? durationInput.value : 5.0) || 5.0);
            const projectId = getActiveProjectId();

            let targetFolder = "root/Geradores";
            const sel = window.selectedLibraryFolder;
            if (sel && sel.path && sel.path !== "root" && !sel.isSmartBin && !sel.isSmartRoot && !sel.path.startsWith("smart_bins_root")) {
                targetFolder = sel.path;
            }

            const matte = createColorMatteGenerator({
                color,
                color_name: name,
                name,
                duration: dur,
                virtual_folder: targetFolder
            });

            virtualFolderMap[`color_matte:${matte.id}`] = targetFolder;
            openFoldersSet.add(targetFolder);
            saveVirtualFoldersState(projectId);
            saveOpenFoldersState(projectId);

            const current = loadColorMattes(projectId);
            current.push(matte);
            saveColorMattes(projectId, current);

            closeModal();
            if (window.libraryInstance) {
                window.libraryInstance.scheduleRenderMedia({ preserveScroll: true });
            }
            if (typeof window.showToast === "function") {
                window.showToast(`Cor sólida "${name}" criada com sucesso!`, "success");
            }
        });
    }

    // Botão de criar Camada de Ajuste na Timeline
    const btnNewAdj = document.getElementById("btn-new-adjustment-layer");
    if (btnNewAdj && !btnNewAdj._hasAdjListener) {
        btnNewAdj._hasAdjListener = true;
        btnNewAdj.addEventListener("click", () => {
            if (window.TIMELINE_STATE) {
                const cut = window.TIMELINE_STATE.addAdjustmentCut({
                    name: "Camada de Ajuste",
                    durationSec: 5.0
                });
                if (typeof window.showToast === "function") {
                    window.showToast("Camada de Ajuste adicionada na pista " + cut.track + "!", "success");
                }
            }
        });
    }
}

export function initLibraryDragAndDrop(libInstance) {
    const libraryContainer = document.getElementById("sidebar-left");
    if (!libraryContainer) return;

    libraryContainer.addEventListener("dragover", (e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
    });

    libraryContainer.addEventListener("drop", async (e) => {
        if (e.target.closest(".tree-folder-header")) return; // Já tratado pelo listener da pasta
        e.preventDefault();
        e.stopPropagation();
        await handleDropToFolder(e, "root");
    });
}


function hasMatchingChildren(node, query, ast = null) {
    if (!query) return true;
    if (!ast) ast = getCachedQueryAST(query);
    if (!ast) return true;
    
    if (node.type === "file") {
        const item = node.video || node.photo;
        return evaluateAST(ast, item, "tab-media");
    }
    if (node.type === "folder") {
        // Smart Bins fechados ainda nao materializaram os filhos: avalia a fonte.
        if (node.sourceItems && Object.keys(node.children).length === 0) {
            return node.sourceItems.some(item => evaluateAST(ast, item, "tab-media"));
        }
        return Object.values(node.children).some(child => hasMatchingChildren(child, query, ast));
    }
    return false;
}

/**
 * Discrimina video de foto. STATE.allVideos/allPhotos marcam `_mediaKind` em
 * renderMedia; as heuristicas abaixo sao apenas fallback para itens avulsos
 * (a checagem antiga `!!item.duration` classificava video de duracao 0 como foto).
 */
/**
 * Contexto resolvido uma vez por render. Antes, cada no da arvore refazia
 * document.getElementById("library-search-input"), parseQuery(...) e
 * localStorage.getItem("library_sort_by") — ~2000 vezes por render.
 */
let renderCtx = { query: "", ast: null, sortBy: "keyword_asc" };
let lastRenderedTree = null;

/**
 * Coleta os caminhos de pasta da ULTIMA arvore renderizada.
 * Antes, expandir/recolher recalculava caminhos a partir do filepath de disco —
 * caminhos que a arvore virtual nao usa mais, entao o botao nao expandia nada.
 */
const SMART_BINS_ROOT = "smart_bins_root";

function collectFolderPaths(node, out = [], filterPrefix = null, skipSmartBins = false) {
    if (!node || node.type !== "folder") return out;
    // Os Smart Bins sao uma VISAO: cada midia aparece de novo em Diárias,
    // Categorias e Tipos. Abrir todos de uma vez quadruplica o DOM sem
    // mostrar nada novo, entao "expandir tudo" nao os inclui — eles abrem
    // no clique direto, que continua funcionando.
    if (skipSmartBins && node.path && node.path.startsWith(SMART_BINS_ROOT)) return out;
    if (node.path && node.path !== "root") {
        if (!filterPrefix || node.path === filterPrefix || node.path.startsWith(filterPrefix + "/")) {
            out.push(node.path);
        }
    }
    if (node.children) {
        for (const key of Object.keys(node.children)) {
            collectFolderPaths(node.children[key], out, filterPrefix, skipSmartBins);
        }
    }
    return out;
}
const _queryASTCache = new Map();

function getCachedQueryAST(query) {
    if (!query) return null;
    if (_queryASTCache.has(query)) return _queryASTCache.get(query);
    let ast = null;
    try {
        ast = parseQuery(query);
    } catch (e) {
        ast = null;
    }
    if (_queryASTCache.size > 40) _queryASTCache.clear();
    _queryASTCache.set(query, ast);
    return ast;
}

function refreshRenderContext() {
    const doc = (window.popoutWindows?.["sidebar-left"]?.document && !window.popoutWindows["sidebar-left"].closed)
        ? window.popoutWindows["sidebar-left"].document
        : (window.libraryInstance?.activeDoc || document);
    const searchInput = doc.getElementById("library-search-input") || document.getElementById("library-search-input");
    const query = searchInput ? searchInput.value.trim() : "";
    const sortSelect = doc.getElementById("library-sort-by") || document.getElementById("library-sort-by");
    // O que o CSS esconde não precisa ser gerado: "mostrar tags" desligado (.hide-tags) esconde
    // chips, falante e etiqueta de tipo; "mostrar status" desligado (.hide-status) esconde os
    // selos; o modo grade esconde chips, falante e sinopse. Trocar qualquer um desses redesenha a
    // lista. Na grade da biblioteca cheia eram ~14 mil chips pesando em todo recálculo de
    // estilo/layout da página.
    const chkTags = doc.getElementById("chk-show-tags") || document.getElementById("chk-show-tags");
    const chkStatus = doc.getElementById("chk-show-status") || document.getElementById("chk-show-status");
    const tagsOn = chkTags ? chkTags.checked : true;
    const isGrid = localStorage.getItem("lib-pref-view-mode") === "grid";
    renderCtx = {
        query,
        ast: query ? getCachedQueryAST(query) : null,
        sortBy: sortSelect?.value || localStorage.getItem("library_sort_by") || "keyword_asc",
        showTagChips: tagsOn && !isGrid,
        showTagBadge: tagsOn,
        showStatusBadge: chkStatus ? chkStatus.checked : true,
        showDesc: !isGrid
    };
    return renderCtx;
}

function isVideoItem(item) {
    if (!item) return false;
    if (item._mediaKind) return item._mediaKind === "video";
    if (item.type === "video") return true;
    if (item.video_type !== undefined) return true;
    return typeof item.duration === "number";
}

/**
 * Chave do mapa legado de bins em localStorage. Antes era so o id numerico —
 * e como video e foto agora dividem a mesma arvore, o video #5 e a foto #5
 * caiam no mesmo bin. Novas gravacoes usam chave "tipo:id".
 */
function mediaFolderKey(item) {
    if (item.kind === "color_matte" || item.is_matte || item.type === "color_matte") return `color_matte:${item.id}`;
    if (item.is_subclip || item.kind === "subclip") return `subclip:${item.id}`;
    return `${isVideoItem(item) ? "video" : "photo"}:${item.id}`;
}

/**
 * Pasta virtual efetiva de um item. O banco e a fonte de verdade; o mapa em
 * localStorage sobrevive apenas como legado dos bins criados antes da coluna
 * virtual_folder existir (e so vale para video, que era a unica aba com drag).
 */
export function getItemVirtualFolder(item) {
    if (item.kind === "color_matte" || item.is_matte || item.type === "color_matte") {
        if (item.virtual_folder && item.virtual_folder !== "root" && !item.virtual_folder.startsWith("smart_bins_root")) {
            return item.virtual_folder;
        }
        const mapped = virtualFolderMap[`color_matte:${item.id}`] || virtualFolderMap[item.id];
        if (mapped && mapped !== "root" && !mapped.startsWith("smart_bins_root")) return mapped;
        return "root/Geradores";
    }
    if (item.is_subclip || item.kind === "subclip") {
        if (item.virtual_folder && item.virtual_folder !== "root") return item.virtual_folder;
        const mapped = virtualFolderMap[`subclip:${item.id}`] || virtualFolderMap[item.id];
        if (mapped && mapped !== "root") return mapped;
        return item.virtual_folder || "root/Subclipes";
    }
    const stored = item.virtual_folder;
    if (stored && stored !== "root") return stored;
    const typed = virtualFolderMap[mediaFolderKey(item)];
    if (typed) return typed;
    if (isVideoItem(item) && virtualFolderMap[item.id]) return virtualFolderMap[item.id];
    return stored || "root";
}

function makeMediaFileNode(item) {
    const name = item.name || item.filename
        || (item.filepath ? item.filepath.split(/[\\/]+/).filter(Boolean).pop() : `Item #${item.id}`);
    const node = { name, type: "file" };
    if (item.kind === "color_matte" || item.is_matte || item.type === "color_matte") node.color_matte = item;
    else if (item.is_subclip || item.kind === "subclip") node.subclip = item;
    else if (isVideoItem(item)) node.video = item;
    else node.photo = item;
    return node;
}

function mediaFileKey(item, name) {
    if (item.kind === "color_matte" || item.is_matte || item.type === "color_matte") return `color_matte_${item.id}_${name}`;
    if (item.is_subclip || item.kind === "subclip") return `subclip_${item.id}_${name}`;
    return `${isVideoItem(item) ? "video" : "photo"}_${item.id}_${name}`;
}

function buildTree(items) {
    const projectId = getActiveProjectId();
    loadVirtualFoldersState(projectId);
    loadOpenFoldersState(projectId);

    const root = {
        name: "Biblioteca",
        type: "folder",
        path: "root",
        children: {},
        isRoot: true,
        isOpen: true
    };

    // Pastas de sistema padronizadas (Geradores, Subclipes, Títulos)
    const systemFolders = [
        { name: "Geradores", path: "root/Geradores" },
        { name: "Subclipes", path: "root/Subclipes" },
        { name: "Títulos", path: "root/Títulos" },
    ];
    systemFolders.forEach(sf => {
        if (!isPathDeleted(sf.path) && !root.children[sf.name]) {
            root.children[sf.name] = {
                name: sf.name,
                type: "folder",
                path: sf.path,
                children: {},
                isSystem: true,
                isOpen: openFoldersSet.has(sf.path)
            };
        }
    });

    // 1. Inserir todos os Bins Virtuais cadastrados no projeto (mesmo vazios)
    if (Array.isArray(window.projectBinsList)) {
        window.projectBinsList.forEach(b => {
            if (isPathDeleted(b.path)) return;
            const relativeParts = b.path.replace(/^root\/?/, "").split("/").filter(Boolean);
            let curr = root;
            let cPath = "root";
            for (let p of relativeParts) {
                cPath = cPath + "/" + p;
                if (!curr.children[p]) {
                    curr.children[p] = {
                        name: p,
                        type: "folder",
                        path: cPath,
                        children: {},
                        color: b.color || virtualFolderColors[cPath],
                        isOpen: openFoldersSet.has(cPath)
                    };
                }
                curr = curr.children[p];
            }
        });
    }

    // Também inserir de virtualEmptyFolders
    virtualEmptyFolders.forEach(folderPath => {
        if (isPathDeleted(folderPath)) return;
        const relativeParts = folderPath.replace(/^root\/?/, "").split("/").filter(Boolean);
        let curr = root;
        let cPath = "root";
        for (let p of relativeParts) {
            cPath = cPath + "/" + p;
            if (!curr.children[p]) {
                curr.children[p] = {
                    name: p,
                    type: "folder",
                    path: cPath,
                    children: {},
                    isOpen: openFoldersSet.has(cPath)
                };
            }
            curr = curr.children[p];
        }
    });

    // 2. Inserir itens de mídia diretamente nos seus bins virtuais (sem poluição de pastas de disco)
    if (items && items.length > 0) {
        items.forEach(v => {
            const vPath = getItemVirtualFolder(v);
            if (isPathDeleted(vPath)) return;

            let current = root;
            if (vPath && vPath !== "root") {
                const folderParts = vPath.replace(/^root\/?/, "").split("/").filter(Boolean);
                let currentPath = "root";
                for (let folderName of folderParts) {
                    currentPath = currentPath + "/" + folderName;
                    if (isPathDeleted(currentPath)) return;
                    if (!current.children[folderName]) {
                        current.children[folderName] = {
                            name: folderName,
                            type: "folder",
                            path: currentPath,
                            children: {},
                            isOpen: openFoldersSet.has(currentPath)
                        };
                    }
                    current = current.children[folderName];
                }
            }

            const fileNode = makeMediaFileNode(v);
            current.children[mediaFileKey(v, fileNode.name)] = fileNode;
        });

        // 3. Montar Ramo de Pastas Inteligentes (Smart Bins)
        //    Os nos-folha guardam apenas a REFERENCIA ao array de itens (sourceItems).
        //    Os nos de arquivo so sao materializados quando a pasta e aberta
        //    (populateFolderChildren) — antes disso cada item era clonado 3x por render.
        const smartRootPath = "smart_bins_root";
        const smartRoot = {
            name: "Pastas Inteligentes",
            type: "folder",
            path: smartRootPath,
            isSmartRoot: true,
            children: {},
            isOpen: openFoldersSet.has(smartRootPath) // Recolhida por padrão, persistida se aberta
        };

        const makeSmartGroup = (parentPath, key, label, groupItems) => ({
            name: label,
            type: "folder",
            path: `${parentPath}/${key}`,
            isSmartBin: true,
            badge: `${groupItems.length}`,
            children: {},
            sourceItems: groupItems,
            isOpen: openFoldersSet.has(`${parentPath}/${key}`)
        });

        // Smart Bin: Diárias de Gravação
        const diariasPath = "smart_bins_root/diarias";
        const diariasNode = {
            name: "Diárias de Gravação",
            type: "folder",
            path: diariasPath,
            isSmartBin: true,
            icon: "fa-calendar-days",
            color: "var(--color-cyan)",
            children: {},
            isOpen: openFoldersSet.has(diariasPath)
        };

        // Smart Bin: Categorias de Triagem
        const catPath = "smart_bins_root/categorias";
        const catNode = {
            name: "Categorias de Triagem",
            type: "folder",
            path: catPath,
            isSmartBin: true,
            icon: "fa-tags",
            color: "var(--color-violet)",
            children: {},
            isOpen: openFoldersSet.has(catPath)
        };

        // Smart Bin: Tipos de Mídia
        const tiposPath = "smart_bins_root/tipos";
        const tiposNode = {
            name: "Tipos de Mídia",
            type: "folder",
            path: tiposPath,
            isSmartBin: true,
            icon: "fa-layer-group",
            color: "#f59e0b",
            children: {},
            isOpen: openFoldersSet.has(tiposPath)
        };

        // Smart Bin: Temas & Departamentos IA
        const temasPath = "smart_bins_root/temas_ia";
        const temasNode = {
            name: "Smart Bins / Temas (IA)",
            type: "folder",
            path: temasPath,
            isSmartBin: true,
            icon: "fa-brain",
            color: "var(--color-cyan)",
            children: {},
            isOpen: openFoldersSet.has(temasPath)
        };

        // Uma única passada sobre os itens alimenta os agrupamentos
        const itemsByDate = {};
        const itemsByCat = {};
        const itemsBySmartBin = {};
        loadManualSmartBinsState(projectId);
        const vids = [];
        const photos = [];
        items.forEach(item => {
            if (item.kind === "color_matte" || item.is_matte || item.type === "color_matte") return;
            const stamp = item.recorded_at || item.created_at || "";
            const dateKey = stamp ? (stamp.split(" ")[0] || "Sem Data") : "Sem Data";
            (itemsByDate[dateKey] || (itemsByDate[dateKey] = [])).push(item);

            const catKey = item.category ? (CATEGORY_LABELS[item.category] || item.category) : "Sem Categoria";
            (itemsByCat[catKey] || (itemsByCat[catKey] = [])).push(item);

            const sbId = getMediaSmartBin(item);
            (itemsBySmartBin[sbId] || (itemsBySmartBin[sbId] = [])).push(item);

            if (isVideoItem(item)) vids.push(item);
            else photos.push(item);
        });

        // Alimenta Temas IA
        SMART_BINS_TAXONOMY.forEach(bin => {
            const binItems = itemsBySmartBin[bin.id] || [];
            if (binItems.length > 0) {
                temasNode.children[bin.id] = makeSmartGroup(temasPath, bin.id, bin.label, binItems);
            }
        });
        smartRoot.children["temas_ia"] = temasNode;

        Object.keys(itemsByDate).sort().reverse().forEach(dt => {
            diariasNode.children[dt] = makeSmartGroup(diariasPath, dt, dt, itemsByDate[dt]);
        });
        smartRoot.children["diarias"] = diariasNode;

        Object.keys(itemsByCat).sort().forEach(cat => {
            catNode.children[cat] = makeSmartGroup(catPath, cat, cat, itemsByCat[cat]);
        });
        smartRoot.children["categorias"] = catNode;

        if (vids.length > 0) tiposNode.children["videos"] = makeSmartGroup(tiposPath, "videos", "Vídeos", vids);
        if (photos.length > 0) tiposNode.children["fotos"] = makeSmartGroup(tiposPath, "fotos", "Fotos", photos);
        smartRoot.children["tipos"] = tiposNode;

        root.children["__smart_bins__"] = smartRoot;
    }

    return root;
}

function formatTimecode(sec) {
    if (isNaN(sec) || sec === null || sec < 0) return "00:00:00:00";
    const fpsVal = Number(window.TIMELINE_STATE?.fps) > 0 ? Number(window.TIMELINE_STATE?.fps) : 24;
    const totalIntFrames = Math.max(0, Math.round(Number(sec) * fpsVal));
    const totalSeconds = Math.floor(totalIntFrames / fpsVal);
    const hrs = Math.floor(totalSeconds / 3600);
    const mins = Math.floor((totalSeconds % 3600) / 60);
    const secs = totalSeconds % 60;
    const frames = Math.min(Math.floor(fpsVal) - 1, Math.max(0, Math.floor(totalIntFrames % fpsVal)));
    
    const pad = (n) => String(Math.floor(Math.abs(Number(n) || 0))).padStart(2, '0');
    return `${pad(hrs)}:${pad(mins)}:${pad(secs)}:${pad(frames)}`;
}

function hasFailedChildren(node) {
    if (node.type === "file") {
        const v = node.video;
        if (!v) return false;
        return window.libraryInstance ? window.libraryInstance.isMediaFailed(v) : false;
    }
    if (node.type === "folder") {
        if (node.sourceItems && Object.keys(node.children).length === 0) {
            return node.sourceItems.some(item =>
                window.libraryInstance ? window.libraryInstance.isMediaFailed(item) : false);
        }
        return Object.values(node.children).some(child => hasFailedChildren(child));
    }
    return false;
}

const ARROW_DOWN_PATH = "M3 6 L8 11 L13 6";
const ARROW_UP_PATH   = "M3 10 L8 5 L13 10";

/**
 * Animação de fluxo vetorial contínuo de 5 setinhas (Opção A em 0.5x = 0.9s de duração suave)
 */
function animateStreamToggle(btnEl, goingToExpand, onComplete) {
    if (!btnEl) {
        if (onComplete) onComplete();
        return;
    }
    const viewport = btnEl.querySelector(".stream-viewport");
    if (!viewport) {
        if (onComplete) onComplete();
        return;
    }

    const count = 5;
    let arrowsHtml = "";
    if (goingToExpand) {
        // Fluxo descendo: 4 setas para baixo e a última apontando para cima
        for (let i = 0; i < count - 1; i++) {
            arrowsHtml += `<svg class="arrow-svg" style="margin-bottom: var(--sp-2);" viewBox="0 0 16 16"><path d="${ARROW_DOWN_PATH}" /></svg>`;
        }
        arrowsHtml += `<svg class="arrow-svg" viewBox="0 0 16 16"><path d="${ARROW_UP_PATH}" /></svg>`;
    } else {
        // Fluxo subindo: 1 seta para baixo na base e 4 setas para cima
        arrowsHtml += `<svg class="arrow-svg" viewBox="0 0 16 16"><path d="${ARROW_DOWN_PATH}" /></svg>`;
        for (let i = 0; i < count - 1; i++) {
            arrowsHtml += `<svg class="arrow-svg" style="margin-top: var(--sp-2);" viewBox="0 0 16 16"><path d="${ARROW_UP_PATH}" /></svg>`;
        }
    }

    viewport.innerHTML = `<div class="stream-track ${goingToExpand ? 'stream-anim-down' : 'stream-anim-up'}">${arrowsHtml}</div>`;
    btnEl.classList.remove("state-collapsed", "state-expanded");
    btnEl.classList.add(goingToExpand ? "state-expanded" : "state-collapsed");

    setTimeout(() => {
        const finalPath = goingToExpand ? ARROW_UP_PATH : ARROW_DOWN_PATH;
        viewport.innerHTML = `<svg class="arrow-svg" viewBox="0 0 16 16"><path d="${finalPath}" /></svg>`;
        if (onComplete) onComplete();
    }, 900);
}

function getItemTimestamp(item) {
    if (!item) return 0;
    const raw = item.recorded_at || item.created_at;
    if (raw) {
        const t = new Date(raw).getTime();
        if (!isNaN(t)) return t;
    }
    return 0;
}

function getItemTypePriority(item, preferredType) {
    if (!item) return 99;
    const isVid = isVideoItem(item);
    if (!isVid) return 3;
    const vType = item.video_type;
    if (preferredType === "interview") {
        if (vType === "interview") return 0;
        if (vType === "broll") return 1;
        return 2;
    } else {
        if (vType === "broll") return 0;
        if (vType === "interview") return 1;
        return 2;
    }
}

export function getMediaContentSortKey(item) {
    if (!item) return "";
    // 1. Entrevistas ou depoimentos com falante/entrevistado identificado
    if (item.video_type === "interview") {
        let person = "";
        if (item.title) {
            const m = item.title.match(/^(?:entrevista\s*(?:com|-|:)?\s*)?([^:\-\n\.\(]+)/i);
            if (m && m[1]) person = m[1].trim();
        }
        if (!person && item.description) {
            const m = item.description.match(/Entrevista com\s+([^,\-\n]+)/i);
            if (m && m[1]) person = m[1].trim();
        }
        if (!person && item.summary) {
            const m = item.summary.match(/Entrevistado:\s*([^,\-\n\.]+)/i);
            if (m && m[1]) person = m[1].trim();
        }
        if (!person && item.tags) {
            try {
                const parsed = typeof item.tags === "string" ? JSON.parse(item.tags) : item.tags;
                const sTag = parsed.find(t => t.startsWith("Speaker:") || t.startsWith("Person:"));
                if (sTag) person = sTag.split(":")[1].trim();
            } catch(e) {}
        }
        if (person) {
            const sub = item.title || item.summary || item.filename || "";
            return `${person} - ${sub}`;
        }
    }
    // 2. Título executivo / gerado pela IA ou editado pelo usuário
    if (item.title && item.title.trim()) return item.title.trim();
    // 3. Título amigável calculado
    const friendly = getFriendlyTitle(item);
    if (friendly && friendly !== item.filename) return friendly;
    // 4. Fallback para nome do arquivo físico
    return item.filename || item.filepath || "";
}
window.getMediaContentSortKey = getMediaContentSortKey;

export function compareMediaItems(itemA, itemB, sortBy = "keyword_asc") {
    if (!itemA && !itemB) return 0;
    if (!itemA) return 1;
    if (!itemB) return -1;

    switch (sortBy) {
        case "keyword_asc": {
            const kwA = getMediaKeyword(itemA);
            const kwB = getMediaKeyword(itemB);
            const comp = kwA.localeCompare(kwB, undefined, { numeric: true, sensitivity: "base" });
            if (comp !== 0) return comp;
            const nameA = itemA.title || itemA.filename || "";
            const nameB = itemB.title || itemB.filename || "";
            return nameA.localeCompare(nameB, undefined, { numeric: true, sensitivity: "base" });
        }
        case "keyword_desc": {
            const kwA = getMediaKeyword(itemA);
            const kwB = getMediaKeyword(itemB);
            const comp = kwB.localeCompare(kwA, undefined, { numeric: true, sensitivity: "base" });
            if (comp !== 0) return comp;
            const nameA = itemA.title || itemA.filename || "";
            const nameB = itemB.title || itemB.filename || "";
            return nameA.localeCompare(nameB, undefined, { numeric: true, sensitivity: "base" });
        }
        case "title_asc": {
            const titleA = getMediaContentSortKey(itemA);
            const titleB = getMediaContentSortKey(itemB);
            return titleA.localeCompare(titleB, undefined, { numeric: true, sensitivity: "base" });
        }
        case "title_desc": {
            const titleA = getMediaContentSortKey(itemA);
            const titleB = getMediaContentSortKey(itemB);
            return titleB.localeCompare(titleA, undefined, { numeric: true, sensitivity: "base" });
        }
        case "filename_asc":
        case "name_asc": {
            const nameA = itemA.filename || itemA.title || "";
            const nameB = itemB.filename || itemB.title || "";
            return nameA.localeCompare(nameB, undefined, { numeric: true, sensitivity: "base" });
        }
        case "filename_desc":
        case "name_desc": {
            const nameA = itemA.filename || itemA.title || "";
            const nameB = itemB.filename || itemB.title || "";
            return nameB.localeCompare(nameA, undefined, { numeric: true, sensitivity: "base" });
        }
        case "duration_asc": {
            // Mais rápido / curto primeiro (0s -> ...)
            const durA = (typeof itemA.duration === "number") ? itemA.duration : 0;
            const durB = (typeof itemB.duration === "number") ? itemB.duration : 0;
            if (durA !== durB) return durA - durB;
            const nameA = itemA.filename || itemA.title || "";
            const nameB = itemB.filename || itemB.title || "";
            return nameA.localeCompare(nameB, undefined, { numeric: true, sensitivity: "base" });
        }
        case "duration_desc": {
            // Mais demorado / longo primeiro (... -> 0s)
            const durA = (typeof itemA.duration === "number") ? itemA.duration : 0;
            const durB = (typeof itemB.duration === "number") ? itemB.duration : 0;
            if (durB !== durA) return durB - durA;
            const nameA = itemA.filename || itemA.title || "";
            const nameB = itemB.filename || itemB.title || "";
            return nameA.localeCompare(nameB, undefined, { numeric: true, sensitivity: "base" });
        }
        case "date_desc": {
            // Recente no topo
            const timeA = getItemTimestamp(itemA);
            const timeB = getItemTimestamp(itemB);
            if (timeB !== timeA) return timeB - timeA;
            return (itemB.id || 0) - (itemA.id || 0);
        }
        case "date_asc": {
            // Antiga no topo
            const timeA = getItemTimestamp(itemA);
            const timeB = getItemTimestamp(itemB);
            if (timeA !== timeB) return timeA - timeB;
            return (itemA.id || 0) - (itemB.id || 0);
        }
        case "type_interview": {
            const prioA = getItemTypePriority(itemA, "interview");
            const prioB = getItemTypePriority(itemB, "interview");
            if (prioA !== prioB) return prioA - prioB;
            if (itemA._mediaKind === "photo" && itemB._mediaKind === "photo") {
                const catA = itemA.category || "";
                const catB = itemB.category || "";
                if (catA !== catB) return catA.localeCompare(catB);
            }
            const nameA = itemA.filename || itemA.title || "";
            const nameB = itemB.filename || itemB.title || "";
            return nameA.localeCompare(nameB, undefined, { numeric: true, sensitivity: "base" });
        }
        case "type_broll": {
            const prioA = getItemTypePriority(itemA, "broll");
            const prioB = getItemTypePriority(itemB, "broll");
            if (prioA !== prioB) return prioA - prioB;
            if (itemA._mediaKind === "photo" && itemB._mediaKind === "photo") {
                const catA = itemA.category || "";
                const catB = itemB.category || "";
                if (catA !== catB) return catA.localeCompare(catB);
            }
            const nameA = itemA.filename || itemA.title || "";
            const nameB = itemB.filename || itemB.title || "";
            return nameA.localeCompare(nameB, undefined, { numeric: true, sensitivity: "base" });
        }
        default: {
            const nameA = itemA.filename || itemA.title || "";
            const nameB = itemB.filename || itemB.title || "";
            return nameA.localeCompare(nameB, undefined, { numeric: true, sensitivity: "base" });
        }
    }
}
window.compareMediaItems = compareMediaItems;

function getSortedChildrenKeys(node) {
    if (!node || !node.children) return [];
    const sortBy = renderCtx.sortBy || localStorage.getItem("library_sort_by") || "keyword_asc";

    return Object.keys(node.children).sort((a, b) => {
        const nodeA = node.children[a];
        const nodeB = node.children[b];
        if (nodeA.type !== nodeB.type) {
            return nodeA.type === "folder" ? -1 : 1;
        }
        if (nodeA.type === "folder") {
            if (sortBy === "name_desc") {
                return b.localeCompare(a, undefined, { numeric: true, sensitivity: "base" });
            }
            return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
        }
        const itemA = nodeA.video || nodeA.photo;
        const itemB = nodeB.video || nodeB.photo;
        if (!itemA || !itemB) return a.localeCompare(b);

        return compareMediaItems(itemA, itemB, sortBy);
    });
}

/**
 * Materializa os nos de arquivo de um Smart Bin apenas quando ele e aberto.
 * Enquanto fechado o no guarda so a referencia ao array de itens.
 */
function materializeSmartBinChildren(node) {
    if (!node || !node.sourceItems) return;
    if (Object.keys(node.children).length > 0) return;
    node.sourceItems.forEach(item => {
        const fileNode = makeMediaFileNode(item);
        node.children[mediaFileKey(item, fileNode.name)] = fileNode;
    });
}

// ── RENDERIZACAO EM BLOCOS ────────────────────────────────────────────
// Montar ~2000 cards de uma vez e uma tarefa unica de ~300ms que trava a
// interface inteira. Aqui o primeiro bloco entra na hora (a lista aparece
// imediatamente) e o resto e preenchido em tempo ocioso, em tarefas curtas.
// Nao usamos rolagem como gatilho de proposito: isso faria a barra de rolagem
// crescer enquanto o usuario rola e quebraria o indice lateral da biblioteca.
const RENDER_CHUNK_SIZE = 120;
// Se o agendador ficar parado esse tempo, monta o resto de uma vez.
const CHUNK_STALL_TIMEOUT_MS = 1000;
const pendingChunkJobs = new Set();

function cancelPendingChunkJobs() {
    pendingChunkJobs.forEach(job => job.cancel());
    pendingChunkJobs.clear();
}

function appendChildrenChunked(node, keys, container, childDepth) {
    const renderRange = (from, to) => {
        const frag = document.createDocumentFragment();
        for (let i = from; i < to; i++) {
            renderTreeNode(node.children[keys[i]], frag, childDepth);
        }
        container.appendChild(frag);
    };

    if (keys.length <= RENDER_CHUNK_SIZE) {
        renderRange(0, keys.length);
        container._flushAllChunks = null;
        if (window.libraryScrollIndex && typeof window.libraryScrollIndex.requestRibbonRedraw === "function") {
            window.libraryScrollIndex.requestRibbonRedraw();
        }
        return;
    }

    cancelPendingChunkJobs(container);

    const win = container?.ownerDocument?.defaultView || window;

    let cursor = RENDER_CHUNK_SIZE;
    renderRange(0, cursor); // primeiro bloco sincrono: a lista nunca aparece vazia

    let rafId = null;
    let stallId = null;

    const parar = () => {
        if (rafId !== null) win.cancelAnimationFrame(rafId);
        if (stallId !== null) win.clearTimeout(stallId);
        rafId = null;
        stallId = null;
    };

    // Monta tudo que falta agora. Usado pela rede de seguranca e por
    // flushAllPendingChunks (revelar um item exige o card no DOM).
    const concluir = () => {
        parar();
        if (cursor < keys.length) {
            renderRange(cursor, keys.length);
            cursor = keys.length;
        }
        pendingChunkJobs.delete(job);
        container._flushAllChunks = null;
        if (window.libraryScrollIndex && typeof window.libraryScrollIndex.requestRibbonRedraw === "function") {
            window.libraryScrollIndex.requestRibbonRedraw();
        }
    };

    const job = { cancel: () => { parar(); container._flushAllChunks = null; } };

    // requestAnimationFrame, nao setTimeout: em janela visivel entrega um bloco
    // por quadro sem travar nada. Com a janela oculta o rAF nao dispara — por
    // isso a rede de seguranca abaixo conclui de uma vez.
    const armarRedeDeSeguranca = () => {
        if (stallId !== null) win.clearTimeout(stallId);
        stallId = win.setTimeout(concluir, CHUNK_STALL_TIMEOUT_MS);
    };

    const step = () => {
        rafId = null;
        const end = Math.min(cursor + RENDER_CHUNK_SIZE, keys.length);
        renderRange(cursor, end);
        cursor = end;
        if (cursor < keys.length) {
            rafId = win.requestAnimationFrame(step);
            armarRedeDeSeguranca();
        } else {
            concluir();
        }
    };

    container._flushAllChunks = concluir;
    pendingChunkJobs.add(job);
    rafId = win.requestAnimationFrame(step);
    armarRedeDeSeguranca();
}

/** Garante que todos os blocos pendentes entraram no DOM (revelar item, exportar, etc). */
export function flushAllPendingChunks(root) {
    const activeDoc = window.libraryScrollIndex?.activeDoc || window.libraryInstance?.activeDoc || (window.popoutWindows?.["sidebar-left"]?.document && !window.popoutWindows["sidebar-left"].closed ? window.popoutWindows["sidebar-left"].document : document);
    const scope = root || activeDoc?.getElementById("media-tree-list") || document.getElementById("media-tree-list");
    if (!scope) return;
    if (typeof scope._flushAllChunks === "function") scope._flushAllChunks();
    const treeList = scope.id === "media-tree-list" ? null : scope.querySelector?.("#media-tree-list");
    if (treeList && typeof treeList._flushAllChunks === "function") {
        treeList._flushAllChunks();
    }
    scope.querySelectorAll?.(".tree-folder-children").forEach(el => {
        if (typeof el._flushAllChunks === "function") el._flushAllChunks();
    });
}
window.flushAllPendingChunks = flushAllPendingChunks;

function populateFolderChildren(node, folderChildren, depth) {
    materializeSmartBinChildren(node);
    folderChildren.innerHTML = "";
    appendChildrenChunked(node, getSortedChildrenKeys(node), folderChildren, depth + 1);
}

function renderTreeNode(node, container, depth = 0) {
    if (node.type === "folder") {
        if (renderCtx.ast && !hasMatchingChildren(node, renderCtx.query, renderCtx.ast)) {
            return;
        }
        if (window.libraryInstance && window.libraryInstance.isFailedFilterActive) {
            if (!hasFailedChildren(node)) {
                return;
            }
        }
        const folderDiv = document.createElement("div");
        folderDiv.className = "tree-folder-container";
        
        const folderHeader = document.createElement("div");
        folderHeader.className = "tree-folder-header";
        folderHeader.style.paddingLeft = `${depth * 10 + 10}px`;
        
        const icon = node.isOpen ? "fa-folder-open" : "fa-folder";
        const chevron = node.isOpen ? "fa-chevron-down" : "fa-chevron-right";
        const folderColor = virtualFolderColors[node.path] || "var(--color-violet)";
        const isFolderOpen = !!node.isOpen;
        const toggleIconPath = isFolderOpen ? ARROW_UP_PATH : ARROW_DOWN_PATH;
        const toggleStateClass = isFolderOpen ? "state-expanded" : "state-collapsed";
        const toggleTitle = isFolderOpen ? "Recolher todas as subpastas" : "Expandir todas as subpastas";
        
        folderHeader.innerHTML = `
            <div style="display: flex; align-items: center; flex: 1; min-width: 0;">
                <i class="fa-solid ${chevron} chevron-icon" style="font-size:var(--fs-9); margin-right:var(--sp-6); color:var(--text-muted);"></i>
                <i class="fa-solid ${icon} folder-icon" style="color:${folderColor}; margin-right:var(--sp-8);"></i>
                <span class="folder-name" style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1;">${node.name}</span>
            </div>
            <div class="folder-actions" style="display: flex; gap: var(--sp-4); margin-right: var(--sp-6);">
                <button class="btn-folder-action" data-action="add-media" title="Importar mídias para esta pasta" style="background: none; border: none; padding: var(--sp-2) var(--sp-4); color: var(--accent); cursor: pointer; font-size: var(--fs-10); display: flex; align-items: center; justify-content: center;">
                    <i class="fa-solid fa-plus"></i>
                </button>
                <button class="btn-folder-action btn-folder-toggle ${toggleStateClass}" data-action="toggle-subfolders" title="${toggleTitle}" style="background: none; border: none; padding: var(--sp-2); cursor: pointer; display: flex; align-items: center; justify-content: center;">
                    <div class="stream-viewport mini">
                        <svg class="arrow-svg" viewBox="0 0 16 16"><path d="${toggleIconPath}" /></svg>
                    </div>
                </button>
            </div>
        `;
        folderHeader.dataset.folderPath = node.path;
        
        const folderChildren = document.createElement("div");
        folderChildren.className = "tree-folder-children";
        if (node.isOpen) {
            populateFolderChildren(node, folderChildren, depth);
            folderChildren.style.display = "block";
            folderChildren.removeAttribute("hidden");
        } else {
            folderChildren.style.display = "none";
            folderChildren.setAttribute("hidden", "true");
        }
        
        folderHeader.addEventListener("click", (e) => {
            e.stopPropagation();
            
            // Marca a pasta selecionada
            window.selectedLibraryFolder = node;
            document.querySelectorAll(".tree-folder-header.selected-folder").forEach(el => el.classList.remove("selected-folder"));
            folderHeader.classList.add("selected-folder");

            const actionBtn = e.target.closest(".btn-folder-action");
            if (actionBtn) {
                const action = actionBtn.dataset.action;
                const path = folderHeader.dataset.folderPath;
                if (action === "add-media") {
                    handleImportToFolder(path, actionBtn);
                    return;
                }
                if (action === "toggle-subfolders") {
                    const isCurrentlyExpanded = actionBtn.classList.contains("state-expanded");
                    const willExpand = !isCurrentlyExpanded;
                    actionBtn.title = willExpand ? "Recolher todas as subpastas" : "Expandir todas as subpastas";
                    animateStreamToggle(actionBtn, willExpand, () => {
                        window.expandCollapseAllSubfolders(path, willExpand);
                    });
                    return;
                }
                return;
            }
            
            node.isOpen = !node.isOpen;
            const newChevron = node.isOpen ? "fa-chevron-down" : "fa-chevron-right";
            const newIcon = node.isOpen ? "fa-folder-open" : "fa-folder";
            
            folderHeader.querySelector(".chevron-icon").className = `fa-solid ${newChevron} chevron-icon`;
            folderHeader.querySelector(".folder-icon").className = `fa-solid ${newIcon} folder-icon`;
            
            const folderToggleBtn = folderHeader.querySelector(".btn-folder-toggle");
            if (folderToggleBtn) {
                folderToggleBtn.classList.remove("state-collapsed", "state-expanded");
                folderToggleBtn.classList.add(node.isOpen ? "state-expanded" : "state-collapsed");
                folderToggleBtn.title = node.isOpen ? "Recolher todas as subpastas" : "Expandir todas as subpastas";
                const vp = folderToggleBtn.querySelector(".stream-viewport");
                if (vp) {
                    const finalPath = node.isOpen ? ARROW_UP_PATH : ARROW_DOWN_PATH;
                    vp.innerHTML = `<svg class="arrow-svg" viewBox="0 0 16 16"><path d="${finalPath}" /></svg>`;
                }
            }
            
            if (node.isOpen) {
                if (folderChildren.children.length === 0) {
                    populateFolderChildren(node, folderChildren, depth);
                }
                folderChildren.style.display = "block";
                folderChildren.removeAttribute("hidden");
                openFoldersSet.add(node.path);
            } else {
                folderChildren.style.display = "none";
                folderChildren.setAttribute("hidden", "true");
                openFoldersSet.delete(node.path);
            }
            saveOpenFoldersState();
        });

        // Clique direito sobre a pasta abre o Menu de Contexto de Bins
        folderHeader.addEventListener("contextmenu", (e) => {
            showFolderContextMenu(e, node, folderHeader);
        });

        // Drag & drop específico sobre a pasta
        folderHeader.addEventListener("dragover", (e) => {
            e.preventDefault();
            e.stopPropagation();
            e.dataTransfer.dropEffect = "copy";
            folderHeader.classList.add("folder-drag-over");
        });
        folderHeader.addEventListener("dragleave", (e) => {
            folderHeader.classList.remove("folder-drag-over");
        });
        folderHeader.addEventListener("drop", async (e) => {
            e.preventDefault();
            e.stopPropagation();
            folderHeader.classList.remove("folder-drag-over");
            await handleDropToFolder(e, node.path);
        });
        
        folderDiv.appendChild(folderHeader);
        folderDiv.appendChild(folderChildren);
        container.appendChild(folderDiv);
    } else if (node.type === "file" && node.video) {
        const v = node.video;
        
        // Verifica se corresponde ao filtro de busca
        if (renderCtx.ast && !evaluateAST(renderCtx.ast, v, "tab-media")) {
            return; // Oculta se não corresponder
        }

        const friendlyTitle = getFriendlyTitle(v);
        const forceRealFilename = window.titleDisplayPreferences && window.titleDisplayPreferences[v.id] === "filename";
        const currentTitle = forceRealFilename ? v.filename : friendlyTitle;
        
        const hasVisionError = window.libraryInstance ? window.libraryInstance.isMediaFailed(v) : (v.status === "error");

        if (window.libraryInstance && window.libraryInstance.isFailedFilterActive) {
            if (!hasVisionError) return;
        }

        const rotV = (v.rotation || 0) % 360;
        const card = document.createElement("div");
        card.className = "media-card tree-file-item" + (v.is_subclip ? " subclip-item" : "") + (hasVisionError ? " has-vision-error" : "") + (rotV ? ` rot-${rotV}` : "");
        card.setAttribute("data-video-id", v.id);
        card.style.paddingLeft = "6px";
        card._mediaData = v;
        card._mediaKind = "video";
        card.addEventListener("mouseenter", (e) => {
            if (window._galleryController) {
                window._galleryController.activeItem = card;
                if (e.shiftKey) {
                    window._galleryController.showShiftHud(card, e);
                }
            }
        });
        card.addEventListener("mousemove", (e) => {
            if (window._galleryController) {
                if (e.shiftKey) {
                    window._galleryController.showShiftHud(card, e);
                } else if (window._galleryController.shiftHud) {
                    window._galleryController.hideShiftHud();
                }
            }
        });
        card.addEventListener("mouseleave", (e) => {
            if (window._galleryController && window._galleryController.activeItem === card) {
                const hud = window._galleryController.shiftHud;
                if (e && e.relatedTarget && hud && (e.relatedTarget === hud || (typeof hud.contains === "function" && hud.contains(e.relatedTarget)))) {
                    return;
                }
                window._galleryController.activeItem = null;
                window._galleryController.hideShiftHud();
            }
        });
        if (STATE.activeVideo && STATE.activeVideo.id === v.id) card.classList.add("active");
        
        const badgeClass = v.video_type === "interview" ? "tag-interview" : "tag-broll";
        const badgeLabel = v.video_type === "interview" ? "Fala" : "Bastidores";
        
        let statusGlow = "";
        let statusBadge = "";
        let actionBtn = "";
        
        const isConverting = STATE.activeConversions && STATE.activeConversions[v.id];
        
        if (v.status === "pending") {
            statusGlow = `<i class="fa-solid fa-circle-notch fa-spin proxy-spin-icon" style="color: var(--accent);" data-tooltip="Gerando proxy..."></i>`;
        } else if (v.status === "transcribing" || v.status === "processing") {
            if (isConverting) {
                statusGlow = `<i class="fa-solid fa-circle-notch fa-spin proxy-spin-icon" style="color: var(--accent);" data-tooltip="Convertendo..."></i>`;
                actionBtn = `<button class="btn-card-action" style="background:transparent; border:none; color:var(--color-rose); cursor:pointer; padding:var(--sp-2);" onclick="event.stopPropagation(); window.cancelConversion(${v.id})" data-tooltip="Cancelar Conversão"><i class="fa-solid fa-circle-stop" style="font-size:var(--fs-10);"></i></button>`;
            } else {
                statusGlow = `<span class="waveform-anim-icon" data-tooltip="Processando áudio / ASR..."><span class="waveform-anim-bar"></span><span class="waveform-anim-bar"></span><span class="waveform-anim-bar"></span><span class="waveform-anim-bar"></span></span>`;
            }
        } else if (v.status === "analyzing") {
            statusGlow = `<i class="fa-solid fa-circle-notch fa-spin" style="color: var(--color-violet);" data-tooltip="Analisando visão com IA..."></i>`;
            actionBtn = `<button class="btn-card-action" style="background:transparent; border:none; color:var(--color-rose); cursor:pointer; padding:var(--sp-2);" onclick="event.stopPropagation(); window.cancelConversion(${v.id})" data-tooltip="Cancelar Análise"><i class="fa-solid fa-circle-stop" style="font-size:var(--fs-10);"></i></button>`;
        } else if (v.status === "transcribed") {
            statusBadge = `<span class="badge" style="color: var(--accent); border-color: var(--t-line-strong, color-mix(in srgb, var(--t-accent, rgb(6, 182, 212)) 30%, transparent));">ASR</span>`;
            actionBtn = `<button class="btn-card-action btn-hover-only" style="background:transparent; border:none; color:var(--text-muted); cursor:pointer; padding: var(--sp-2);" onclick="event.stopPropagation(); window.deleteProxy(${v.id})" data-tooltip="Deletar Proxy"><i class="fa-solid fa-trash-can" style="font-size: var(--fs-10);"></i></button>`;
        } else if (v.status === "analyzed") {
            if (hasVisionError) {
                statusBadge = `<span class="badge" style="color: var(--color-rose); border-color: var(--t-line-strong, rgba(244, 63, 94, 0.4));">FALHA VISUAL</span>`;
            } else {
                statusBadge = `<span class="badge" style="color: var(--color-violet); border-color: var(--t-line-strong, rgba(138, 92, 246, 0.3));">VISÃO</span>`;
            }
            actionBtn = `<button class="btn-card-action btn-hover-only" style="background:transparent; border:none; color:var(--text-muted); cursor:pointer; padding: var(--sp-2);" onclick="event.stopPropagation(); window.deleteProxy(${v.id})" data-tooltip="Deletar Proxy"><i class="fa-solid fa-trash-can" style="font-size: var(--fs-10);"></i></button>`;
        } else if (v.status === "ingested") {
            actionBtn = `<button class="btn-card-action btn-hover-only" style="background:transparent; border:none; color:var(--text-muted); cursor:pointer; padding: var(--sp-2);" onclick="event.stopPropagation(); window.deleteProxy(${v.id})" data-tooltip="Deletar Proxy"><i class="fa-solid fa-trash-can" style="font-size: var(--fs-10);"></i></button>`;
        } else if (v.status === "error") {
            statusGlow = `<i class="fa-solid fa-triangle-exclamation" style="color: var(--color-rose);" data-tooltip="Erro no processamento!"></i>`;
            actionBtn = `<button class="btn-card-action" style="background:transparent; border:none; color:var(--text-secondary); cursor:pointer; padding: var(--sp-2);" onclick="event.stopPropagation(); window.deleteProxy(${v.id})" data-tooltip="Limpar Vídeo/Proxy"><i class="fa-solid fa-trash-can" style="font-size: var(--fs-10);"></i></button>`;
        }
        
        // Thumbnail (Real ou Ícone)
        const showRealThumb = !document.body.classList.contains("hide-thumbnails") && document.getElementById("chk-show-thumbnails")?.checked !== false;
        let thumbContent = `<i class="fa-solid ${v.is_subclip ? 'fa-scissors' : (v.video_type === 'interview' ? 'fa-microphone-lines' : 'fa-film')}"></i>`;
        if (v.kind === "color_matte") {
            thumbContent = `<div style="width:100%; height:100%; background-color:${v.color}; border-radius:3px;"></div>`;
            actionBtn = `<button class="btn-card-action btn-hover-only" style="background:transparent; border:none; color:var(--text-muted); cursor:pointer; padding: var(--sp-2);" onclick="event.stopPropagation(); window.deleteColorMatte(window.getActiveProjectId(), '${v.id}')" data-tooltip="Excluir Cor Sólida"><i class="fa-solid fa-trash-can" style="font-size: var(--fs-10);"></i></button>`;
            statusBadge = `<span class="badge" style="color: #fff; background: rgba(0,0,0,0.5); border-color: var(--border-glass);">${v.color_name || 'COR'}</span>`;
        } else if (showRealThumb && v.status !== "pending" && v.status !== "error") {
            const thumbVidId = v.parent_video_id || v.id;
            const vVersion = v._thumbVersion || v.thumb_version || v.updated_at || "";
            const qs = vVersion ? `?v=${vVersion}` : "";
            const fallbackIcon = v.is_subclip ? 'fa-scissors' : (v.video_type === 'interview' ? 'fa-microphone-lines' : 'fa-film');
            let thumbSrc = `/api/video/${thumbVidId}/thumbnail${qs}`;
            if (v.is_subclip && v.in !== undefined && v.in !== null) {
                const startSec = Math.max(0, Number(v.in)).toFixed(1);
                thumbSrc = `/api/video/${thumbVidId}/thumbnail-at?time=${startSec}&quality=hq`;
            }
            thumbContent = `<img src="${thumbSrc}" alt="Thumb" loading="lazy" decoding="async" onerror="this.onerror=null; if(this.src.includes('thumbnail-at')){ this.src='/api/video/${thumbVidId}/thumbnail${qs}'; } else { this.style.display='none'; if(this.parentNode) this.parentNode.insertAdjacentHTML('beforeend', '<i class=\\'fa-solid ${fallbackIcon}\\'></i>'); }">`;
        }
        
        // Toggle title display icon
        const toggleTitleIcon = forceRealFilename ? "fa-file-signature" : "fa-font";
        const toggleTitleTitle = forceRealFilename ? "Mostrar Título Contextual" : "Mostrar Nome do Arquivo Real";
        const toggleBtnHtml = `<button class="btn-toggle-filename" data-tooltip="${toggleTitleTitle}"><i class="fa-solid ${toggleTitleIcon}"></i></button>`;

        // Tooltip rica e direta via buildMediaTooltip
        const tooltip = buildMediaTooltip(v, "video", forceRealFilename);
        const { descHtml, speakerHtml, tagsHtml } = getMediaRichContent(v, "video", currentTitle);

        const visionBadgeHtml = hasVisionError ? `<div class="vision-error-badge" data-tooltip="Falha visual detectada. Clique em Reanalisar Falhas no topo"><i class="fa-solid fa-triangle-exclamation"></i> Falha Visual</div>` : '';

        const overrideBtnHtml = hasVisionError
            ? `<button class="btn-card-action btn-hover-only btn-quick-override-ok" style="background:transparent; border:none; color:var(--color-emerald); cursor:pointer; padding: var(--sp-2);" data-tooltip="Marcar como Analisado (Ignorar Falha)"><i class="fa-solid fa-circle-check" style="font-size: var(--fs-10);"></i></button>`
            : `<button class="btn-card-action btn-hover-only btn-quick-override-fail" style="background:transparent; border:none; color:var(--text-muted); cursor:pointer; padding: var(--sp-2);" data-tooltip="Sinalizar Falha Visual (Mandar para Reanálise)"><i class="fa-solid fa-triangle-exclamation" style="font-size: var(--fs-10);"></i></button>`;

        const subclipBadgeHtml = v.is_subclip
            ? `<span class="badge badge-subclip" style="background: var(--t-tint-3, rgba(168, 85, 247, 0.2)); border: 1px solid var(--t-line-strong, rgba(168, 85, 247, 0.4)); color: #c084fc; font-size: var(--fs-10); padding: var(--sp-1) var(--sp-4); border-radius: 3px; font-weight: 600; display: inline-flex; align-items: center; gap: var(--sp-2);"><i class="fa-solid fa-scissors"></i> SUBCLIPE</span>`
            : `<span class="badge-tag ${badgeClass}">${badgeLabel}</span>`;

        card.innerHTML = `
            <div class="media-thumbnail" style="position: relative;">
                ${thumbContent}
                ${visionBadgeHtml}
                <button class="btn-select-similar-item" data-tooltip="Selecionar para busca por similaridade" style="position: absolute; top: 4px; left: 4px; width: 16px; height: 16px; border: none; background: rgba(0,0,0,0.6); color: var(--text-muted); font-size: var(--fs-10); cursor: pointer; display: none; align-items: center; justify-content: center; border-radius: 3px; z-index: 10;">
                    <i class="fa-regular fa-square"></i>
                </button>
            </div>
            <div class="media-info">
                <h4 data-tooltip="${escapeHtml(tooltip)}">
                    ${toggleBtnHtml}
                    <span class="clip-title-text">${escapeHtml(currentTitle)}</span>
                </h4>
                <div class="media-meta-row">
                    <span class="media-duration">${v.duration ? formatTimecode(v.duration).substring(3, 11) : "00:00:00"}</span>
                    ${seloDaCopiaHtml(v)}
                    ${statusGlow}
                    ${renderCtx.showStatusBadge !== false ? statusBadge : ""}
                    ${(v.is_subclip ? renderCtx.showStatusBadge : renderCtx.showTagBadge) !== false ? subclipBadgeHtml : ""}
                    ${speakerHtml}
                    ${overrideBtnHtml}
                    ${actionBtn}
                </div>
                ${descHtml}
                ${tagsHtml}
            </div>
        `;

        const qOverrideOk = card.querySelector(".btn-quick-override-ok");
        if (qOverrideOk) {
            qOverrideOk.addEventListener("click", async (e) => {
                e.stopPropagation();
                try {
                    await CapIAuAPI.overrideVideoStatus(v.id, "analyzed");
                    if (window.libraryInstance) await window.libraryInstance.reloadData();
                } catch (err) {
                    alert("Erro ao marcar como analisado: " + err.message);
                }
            });
        }

        const qOverrideFail = card.querySelector(".btn-quick-override-fail");
        if (qOverrideFail) {
            qOverrideFail.addEventListener("click", async (e) => {
                e.stopPropagation();
                try {
                    await CapIAuAPI.overrideVideoStatus(v.id, "error");
                    if (window.libraryInstance) await window.libraryInstance.reloadData();
                } catch (err) {
                    alert("Erro ao sinalizar falha: " + err.message);
                }
            });
        }
        
        const selectBtn = card.querySelector(".btn-select-similar-item");
        if (selectBtn) {
            selectBtn.addEventListener("click", (e) => {
                e.stopPropagation();
                e.preventDefault();
                window.toggleSelectSimilarItem("video", v.id, v.filename || friendlyTitle, card, null, v.video_type || null);
            });
        }
        
        const isSelected = window.selectedSimilarItems && window.selectedSimilarItems.some(item => item.kind === "video" && item.id === v.id);
        if (isSelected) {
            card.classList.add("selected-for-similar");
            const selectIcon = selectBtn ? selectBtn.querySelector("i") : null;
            if (selectIcon) {
                selectIcon.className = "fa-solid fa-square-check";
                selectIcon.style.color = "var(--accent)";
            }
        }

        const isFailedFilter = window.libraryInstance && window.libraryInstance.isFailedFilterActive;
        const isFailedSelected = isFailedFilter && window.libraryInstance.selectedFailedIds.has(v.id);

        if (isFailedFilter) {
            if (selectBtn) {
                selectBtn.style.display = "flex";
                const selectIcon = selectBtn.querySelector("i");
                if (isFailedSelected) {
                    card.classList.add("selected-for-similar");
                    card.style.borderColor = "#facc15";
                    if (selectIcon) {
                        selectIcon.className = "fa-solid fa-square-check";
                        selectIcon.style.color = "#facc15";
                    }
                } else {
                    card.classList.remove("selected-for-similar");
                    card.style.borderColor = "";
                    if (selectIcon) {
                        selectIcon.className = "fa-regular fa-square";
                        selectIcon.style.color = "var(--text-muted)";
                    }
                }

                selectBtn.replaceWith(selectBtn.cloneNode(true));
                const newSelectBtn = card.querySelector(".btn-select-similar-item");
                if (newSelectBtn) {
                    newSelectBtn.addEventListener("click", (e) => {
                        e.stopPropagation();
                        e.preventDefault();
                        if (window.libraryInstance.selectedFailedIds.has(v.id)) {
                            window.libraryInstance.selectedFailedIds.delete(v.id);
                        } else {
                            window.libraryInstance.selectedFailedIds.add(v.id);
                        }
                        window.libraryInstance.renderVideos(STATE.allVideos);
                        window.libraryInstance.checkFailedMediaCount();
                    });
                }
            }

            card.addEventListener("click", (e) => {
                if (e.target.closest(".btn-toggle-filename") || e.target.closest(".btn-card-action") || e.target.closest(".btn-select-similar-item")) return;
                if (window.libraryInstance.selectedFailedIds.has(v.id)) {
                    window.libraryInstance.selectedFailedIds.delete(v.id);
                } else {
                    window.libraryInstance.selectedFailedIds.add(v.id);
                }
                window.libraryInstance.renderVideos(STATE.allVideos);
                window.libraryInstance.checkFailedMediaCount();
            });
        }
        
        card.addEventListener("click", (e) => {
            if (e.target.closest("button") || e.target.closest(".btn-card-action") || e.target.closest(".btn-toggle-filename") || e.target.closest(".btn-select-similar-item") || e.target.closest("input")) return;

            if (_librarySingleClickTimer) {
                clearTimeout(_librarySingleClickTimer);
                _librarySingleClickTimer = null;
            }

            _librarySingleClickTimer = setTimeout(() => {
                _librarySingleClickTimer = null;
                STATE.activeVideo = v;
                window.activeFocusedPlayer = "source";
            }, 250);
        });

        // Clique direito aciona o Super-Menu de Contexto
        card.addEventListener("contextmenu", (e) => {
            if (_librarySingleClickTimer) {
                clearTimeout(_librarySingleClickTimer);
                _librarySingleClickTimer = null;
            }
            showMediaContextMenu(e, v, "video", card);
        });

        // Arrastar-e-soltar do vídeo para a timeline com dimensões reais e In/Out
        card.draggable = true;
        card.addEventListener("dragstart", (e) => {
            if (_librarySingleClickTimer) {
                clearTimeout(_librarySingleClickTimer);
                _librarySingleClickTimer = null;
            }
            if (v.kind === "color_matte") {
                const payload = {
                    type: "color_matte",
                    kind: "color_matte",
                    tipo: "cor",
                    id: v.id,
                    color: v.color,
                    color_name: v.color_name,
                    name: v.name,
                    duration: v.duration || 5.0,
                    duration_seconds: v.duration || 5.0,
                    duration_frames: v.duration_frames || 120,
                    blend_mode: v.blend_mode || v.blendMode || "normal",
                    virtual_folder: v.virtual_folder || "root/Geradores"
                };
                STATE.activeDragMedia = payload;
                e.dataTransfer.setData("application/x-capiau-media", JSON.stringify(payload));
                e.dataTransfer.effectAllowed = "copy";
                return;
            }
            let inTime = 0.0;
            let outTime = (v.duration && v.duration > 0) ? v.duration : 5.0;
            if (v.is_subclip) {
                inTime = (v.in !== undefined && v.in !== null) ? Number(v.in) : 0.0;
                outTime = (v.out !== undefined && v.out !== null) ? Number(v.out) : (v.duration || 5.0);
            } else {
                const savedMarkers = (STATE && typeof STATE.getMediaMarkers === "function") ? STATE.getMediaMarkers(v.id) : null;
                if (savedMarkers && savedMarkers.in !== null && savedMarkers.in !== undefined) {
                    inTime = savedMarkers.in;
                } else if (STATE.activeVideo && STATE.activeVideo.id === v.id && STATE.markerIn !== null && STATE.markerIn !== undefined) {
                    inTime = STATE.markerIn;
                }
                if (savedMarkers && savedMarkers.out !== null && savedMarkers.out !== undefined && savedMarkers.out > inTime) {
                    outTime = savedMarkers.out;
                } else if (STATE.activeVideo && STATE.activeVideo.id === v.id && STATE.markerOut !== null && STATE.markerOut !== undefined && STATE.markerOut > inTime) {
                    outTime = STATE.markerOut;
                }
                if (outTime <= inTime) outTime = (v.duration && v.duration > 0) ? v.duration : 5.0;
            }
            const effDur = Math.max(0.1, outTime - inTime);

            STATE.activeDragMedia = {
                type: "video",
                id: v.parent_video_id || v.id,
                subclip_id: v.is_subclip ? v.id : null,
                is_subclip: !!v.is_subclip,
                parent_video_id: v.parent_video_id || null,
                hard_boundaries: !!v.hard_boundaries,
                title: currentTitle,
                filename: v.filename,
                duration: v.duration || 5.0,
                inTime: inTime,
                outTime: outTime,
                effectiveDuration: effDur,
                video_type: v.video_type || null,
                rotation: (v.rotation || 0) % 360
            };

            e.dataTransfer.setData("application/x-capiau-media", JSON.stringify({
                type: "video",
                id: v.parent_video_id || v.id,
                subclip_id: v.is_subclip ? v.id : null,
                is_subclip: !!v.is_subclip,
                parent_video_id: v.parent_video_id || null,
                hard_boundaries: !!v.hard_boundaries,
                name: currentTitle,
                inTime: inTime,
                outTime: outTime,
                duration: effDur,
                rotation: (v.rotation || 0) % 360
            }));
            e.dataTransfer.effectAllowed = "copy";
        });
        card.addEventListener("dragend", () => {
            STATE.activeDragMedia = null;
            if (window.TIMELINE_INTERACTION?.renderer) {
                window.TIMELINE_INTERACTION.renderer.dropIndicator = null;
                window.TIMELINE_INTERACTION.renderer.activeSnapFrame = null;
                window.TIMELINE_INTERACTION.renderer.requestRedraw();
            }
        });

        // Listener para alternar título
        const toggleBtn = card.querySelector(".btn-toggle-filename");
        if (toggleBtn) {
            toggleBtn.addEventListener("click", (e) => {
                e.stopPropagation();
                if (_librarySingleClickTimer) {
                    clearTimeout(_librarySingleClickTimer);
                    _librarySingleClickTimer = null;
                }
                if (!window.titleDisplayPreferences) window.titleDisplayPreferences = {};
                window.titleDisplayPreferences[v.id] = forceRealFilename ? "friendly" : "filename";
                localStorage.setItem("titleDisplayPreferences", JSON.stringify(window.titleDisplayPreferences));
                // Recarrega biblioteca inteira para re-renderizar
                STATE.emit("videosUpdated", STATE.allVideos);
            });
        }
        
        // Duplo clique no card insere o vídeo na timeline com suporte a atalhos de modificadores
        card.addEventListener("dblclick", (e) => {
            if (e.target.closest("button") || e.target.closest(".btn-card-action") || e.target.closest(".btn-toggle-filename") || e.target.closest(".btn-select-similar-item") || e.target.closest("input")) return;
            e.preventDefault();
            e.stopPropagation();
            
            if (_librarySingleClickTimer) {
                clearTimeout(_librarySingleClickTimer);
                _librarySingleClickTimer = null;
            }

            if (v.kind === "color_matte") {
                if (window.TIMELINE_STATE && typeof window.TIMELINE_STATE.addColorMatteCut === "function") {
                    const dur = (v.duration && v.duration > 0) ? v.duration : 5.0;
                    window.TIMELINE_STATE.addColorMatteCut({
                        color: v.color || "#000000",
                        color_name: v.color_name || v.name || "Cor Sólida",
                        name: v.name || "Cor Sólida",
                        durationSec: dur,
                        track: "V1"
                    });
                }
                return;
            }

            let mode = "end";
            if (e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
                mode = "playhead";
            } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
                mode = "first_gap";
            } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey) {
                mode = "next_gap";
            } else if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey) {
                mode = "start";
            } else if (e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
                mode = "ripple";
            } else if ((e.ctrlKey || e.metaKey) && e.altKey) {
                mode = "overlay";
            }

            let inTime = 0.0;
            let outTime = (v.duration && v.duration > 0) ? v.duration : 5.0;
            if (v.is_subclip) {
                inTime = (v.in !== undefined && v.in !== null) ? Number(v.in) : 0.0;
                outTime = (v.out !== undefined && v.out !== null) ? Number(v.out) : (v.duration || 5.0);
            } else if (STATE.activeVideo && STATE.activeVideo.id === v.id) {
                if (STATE.markerIn !== null && STATE.markerIn !== undefined) inTime = STATE.markerIn;
                if (STATE.markerOut !== null && STATE.markerOut !== undefined && STATE.markerOut > inTime) outTime = STATE.markerOut;
            }

            if (window.TIMELINE_STATE && typeof window.TIMELINE_STATE.insertMedia === "function") {
                window.TIMELINE_STATE.insertMedia({
                    type: "video",
                    id: v.parent_video_id || v.id,
                    is_subclip: !!v.is_subclip,
                    subclip_id: v.is_subclip ? v.id : null,
                    parent_video_id: v.parent_video_id || null,
                    name: currentTitle,
                    hard_boundaries: !!v.hard_boundaries,
                    inSec: inTime,
                    outSec: outTime,
                    mode: mode
                });
            }
        });

        container.appendChild(card);
    } else if (node.type === "file" && node.photo) {
        const p = node.photo;
        if (renderCtx.ast && !evaluateAST(renderCtx.ast, p, "tab-media")) {
            return;
        }
        
        const rotP = (p.rotation || 0) % 360;
        const card = document.createElement("div");
        card.className = "media-card tree-file-item photo-item" + (rotP ? ` rot-${rotP}` : "");
        card.setAttribute("data-photo-id", p.id);
        card.style.paddingLeft = "6px";
        card._mediaData = p;
        card._mediaKind = "photo";
        card.addEventListener("mouseenter", (e) => {
            if (window._galleryController) {
                window._galleryController.activeItem = card;
                if (e.shiftKey) {
                    window._galleryController.showShiftHud(card, e);
                }
            }
        });
        card.addEventListener("mousemove", (e) => {
            if (window._galleryController) {
                if (e.shiftKey) {
                    window._galleryController.showShiftHud(card, e);
                } else if (window._galleryController.shiftHud) {
                    window._galleryController.hideShiftHud();
                }
            }
        });
        card.addEventListener("mouseleave", (e) => {
            if (window._galleryController && window._galleryController.activeItem === card) {
                const hud = window._galleryController.shiftHud;
                if (e && e.relatedTarget && hud && (e.relatedTarget === hud || (typeof hud.contains === "function" && hud.contains(e.relatedTarget)))) {
                    return;
                }
                window._galleryController.activeItem = null;
                window._galleryController.hideShiftHud();
            }
        });
        if (STATE.activePhoto && STATE.activePhoto.id === p.id) card.classList.add("active");
        
        // Card da biblioteca usa a miniatura (~320px), nao o proxy de 1024px.
        // O lightbox continua abrindo o proxy/original em resolucao cheia.
        const src = `/api/photo/${p.id}/thumbnail`;
        const isRaw = p.filename.toLowerCase().match(/\.(arw|cr2|nef|dng|pef|raf|orf|rw2|raw)$/);
        
        let imgHtml = "";
        let clickEnabled = true;
        let statusBadge = "";
        let statusGlow = "";
        
        if (p.status === 'pending') {
            statusGlow = `<i class="fa-solid fa-circle-notch fa-spin" style="color: var(--accent);" data-tooltip="Gerando Proxy..."></i>`;
            imgHtml = `<div class="photo-placeholder-loading"><i class="fa-solid fa-circle-notch fa-spin"></i><span>Proxy...</span></div>`;
            if (isRaw) clickEnabled = false;
        } else if (p.status === 'error') {
            statusGlow = `<i class="fa-solid fa-triangle-exclamation" style="color: var(--color-rose);" data-tooltip="Falha no Proxy"></i>`;
            imgHtml = `<div class="photo-placeholder-error"><i class="fa-solid fa-triangle-exclamation"></i><span>Erro</span></div>`;
            if (isRaw) clickEnabled = false;
        } else {
            if (isRaw && !p.proxy_path) {
                statusGlow = `<i class="fa-solid fa-circle-notch fa-spin" style="color: var(--accent);" data-tooltip="Processando RAW..."></i>`;
                imgHtml = `<div class="photo-placeholder-loading"><i class="fa-solid fa-circle-notch fa-spin"></i><span>RAW...</span></div>`;
                clickEnabled = false;
            } else {
                imgHtml = `<img src="${src}" alt="${escapeHtml(p.filename)}" loading="lazy" decoding="async">`;
            }
        }
        
        if (isRaw) {
            statusBadge = `<span class="badge" style="color: var(--color-purple); border-color: var(--t-line-strong, rgba(168, 85, 247, 0.3));">RAW</span>`;
        } else {
            statusBadge = `<span class="badge" style="color: var(--accent); border-color: var(--t-line-strong, color-mix(in srgb, var(--t-accent, rgb(6, 182, 212)) 30%, transparent));">FOTO</span>`;
        }
        
        const friendlyTitle = p.title || p.description || p.filename;
        const forceRealFilename = window.titleDisplayPreferences && window.titleDisplayPreferences[p.id] === "filename";
        const currentTitle = forceRealFilename ? p.filename : friendlyTitle;
        
        const toggleTitleIcon = forceRealFilename ? "fa-file-signature" : "fa-font";
        const toggleTitleTitle = forceRealFilename ? "Mostrar Título Contextual" : "Mostrar Nome do Arquivo Real";
        const toggleBtnHtml = `<button class="btn-toggle-filename" data-tooltip="${toggleTitleTitle}"><i class="fa-solid ${toggleTitleIcon}"></i></button>`;

        const categoryLabel = p.category ? p.category : 'Foto';
        // Tooltip rica e direta via buildMediaTooltip
        const tooltip = buildMediaTooltip(p, "photo", forceRealFilename);
        const { descHtml, tagsHtml } = getMediaRichContent(p, "photo", currentTitle);
        
        card.innerHTML = `
            <div class="media-thumbnail photo-thumb-container" style="position: relative;">
                ${imgHtml}
                <button class="btn-select-similar-item" data-tooltip="Selecionar para busca por similaridade" style="position: absolute; top: 4px; left: 4px; width: 16px; height: 16px; border: none; background: rgba(0,0,0,0.6); color: var(--text-muted); font-size: var(--fs-10); cursor: pointer; display: none; align-items: center; justify-content: center; border-radius: 3px; z-index: 10;">
                    <i class="fa-regular fa-square"></i>
                </button>
            </div>
            <div class="media-info">
                <h4 data-tooltip="${escapeHtml(tooltip)}">
                    ${toggleBtnHtml}
                    <span class="clip-title-text">${escapeHtml(currentTitle)}</span>
                </h4>
                <div class="media-meta-row">
                    ${statusGlow}
                    ${renderCtx.showStatusBadge !== false ? statusBadge : ""}
                    ${renderCtx.showTagBadge !== false ? `<span class="badge-tag tag-broll">${categoryLabel}</span>` : ""}
                    <button class="btn-photo-add-timeline btn-card-action" data-tooltip="Adicionar à timeline (still)"><i class="fa-solid fa-plus"></i></button>
                    <button class="btn-photo-similar btn-card-action" data-tooltip="Encontrar similares"><i class="fa-solid fa-images"></i></button>
                </div>
                ${descHtml}
                ${tagsHtml}
            </div>
        `;
        
        const selectBtn = card.querySelector(".btn-select-similar-item");
        if (selectBtn) {
            selectBtn.addEventListener("click", (e) => {
                e.stopPropagation();
                e.preventDefault();
                window.toggleSelectSimilarItem("photo", p.id, p.title || p.filename, card);
            });
        }
        
        const isSelected = window.selectedSimilarItems && window.selectedSimilarItems.some(item => item.kind === "photo" && item.id === p.id);
        if (isSelected) {
            card.classList.add("selected-for-similar");
            const selectIcon = selectBtn ? selectBtn.querySelector("i") : null;
            if (selectIcon) {
                selectIcon.className = "fa-solid fa-square-check";
                selectIcon.style.color = "var(--accent)";
            }
        }
        
        const toggleBtn = card.querySelector(".btn-toggle-filename");
        if (toggleBtn) {
            toggleBtn.addEventListener("click", (e) => {
                e.stopPropagation();
                if (!window.titleDisplayPreferences) window.titleDisplayPreferences = {};
                window.titleDisplayPreferences[p.id] = forceRealFilename ? "friendly" : "filename";
                localStorage.setItem("titleDisplayPreferences", JSON.stringify(window.titleDisplayPreferences));
                if (STATE.allPhotos) STATE.emit("photosUpdated", STATE.allPhotos);
            });
        }
        
        const addBtn = card.querySelector(".btn-photo-add-timeline");
        if (addBtn) {
            addBtn.addEventListener("click", (e) => {
                e.stopPropagation();
                if (window.TIMELINE_STATE) window.TIMELINE_STATE.addPhotoCut(p.id, {});
            });
        }
        
        const similarBtn = card.querySelector(".btn-photo-similar");
        if (similarBtn) {
            similarBtn.addEventListener("click", (e) => {
                e.stopPropagation();
                if (window.showSimilarMedia) window.showSimilarMedia("photo", p.id, { label: p.title || p.filename });
            });
        }
        
        // Clique direito aciona o Super-Menu de Contexto
        card.addEventListener("contextmenu", (e) => {
            if (_librarySingleClickTimer) {
                clearTimeout(_librarySingleClickTimer);
                _librarySingleClickTimer = null;
            }
            showMediaContextMenu(e, p, "photo", card);
        });

        if (clickEnabled) {
            card.style.cursor = "pointer";
            card.draggable = true;
            card.addEventListener("dragstart", (e) => {
                if (_librarySingleClickTimer) {
                    clearTimeout(_librarySingleClickTimer);
                    _librarySingleClickTimer = null;
                }
                const effDur = 5.0;
                STATE.activeDragMedia = {
                    type: "photo",
                    id: p.id,
                    title: currentTitle,
                    filename: p.filename,
                    duration: effDur,
                    inTime: 0,
                    outTime: effDur,
                    effectiveDuration: effDur,
                    rotation: (p.rotation || 0) % 360
                };

                e.dataTransfer.setData("application/x-capiau-media", JSON.stringify({
                    type: "photo",
                    id: p.id,
                    inTime: 0,
                    outTime: effDur,
                    duration: effDur,
                    rotation: (p.rotation || 0) % 360
                }));
                e.dataTransfer.effectAllowed = "copy";
            });
            card.addEventListener("dragend", () => {
                STATE.activeDragMedia = null;
                if (window.TIMELINE_INTERACTION?.renderer) {
                    window.TIMELINE_INTERACTION.renderer.dropIndicator = null;
                    window.TIMELINE_INTERACTION.renderer.activeSnapFrame = null;
                    window.TIMELINE_INTERACTION.renderer.requestRedraw();
                }
            });
            card.addEventListener("click", (e) => {
                if (e.target.closest("button") || e.target.closest(".btn-card-action") || e.target.closest(".btn-toggle-filename") || e.target.closest(".btn-select-similar-item") || e.target.closest("input")) return;

                if (_librarySingleClickTimer) {
                    clearTimeout(_librarySingleClickTimer);
                    _librarySingleClickTimer = null;
                }

                _librarySingleClickTimer = setTimeout(() => {
                    _librarySingleClickTimer = null;
                    if (STATE.openPhotosInPlayer) {
                        STATE.activePhoto = p;
                    } else {
                        const libInstance = window.libraryInstance || window.panelsManager?.library;
                        STATE.currentPhotoList = STATE.allPhotos || [p];
                        STATE.currentPhotoIndex = (STATE.currentPhotoList).indexOf(p);
                        if (libInstance && typeof libInstance.openLightbox === 'function') {
                            libInstance.openLightbox(p);
                        }
                    }
                }, 250);
            });
        }
        
        // Duplo clique no card insere a foto na timeline com suporte a atalhos de modificadores
        card.addEventListener("dblclick", (e) => {
            if (e.target.closest("button") || e.target.closest(".btn-card-action") || e.target.closest(".btn-toggle-filename") || e.target.closest(".btn-select-similar-item") || e.target.closest("input")) return;
            e.preventDefault();
            e.stopPropagation();

            if (_librarySingleClickTimer) {
                clearTimeout(_librarySingleClickTimer);
                _librarySingleClickTimer = null;
            }

            let mode = "end";
            if (e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
                mode = "playhead";
            } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
                mode = "first_gap";
            } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey) {
                mode = "next_gap";
            } else if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey) {
                mode = "start";
            } else if (e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
                mode = "ripple";
            } else if ((e.ctrlKey || e.metaKey) && e.altKey) {
                mode = "overlay";
            }
            
            if (window.TIMELINE_STATE && typeof window.TIMELINE_STATE.insertMedia === "function") {
                window.TIMELINE_STATE.insertMedia({
                    type: "photo",
                    id: p.id,
                    inSec: 0,
                    outSec: 5.0,
                    mode: mode
                });
            }
        });
        
        container.appendChild(card);
    }
}

// Expor utilitários e ações globais para compatibilidade com onclick inline do HTML
window.cancelConversion = async function(videoId) {
    const ok = await (window.showConfirmModal || showConfirmModal)({
        title: "Cancelar Tarefa",
        message: "Deseja cancelar a tarefa ativa desse vídeo?",
        confirmText: "Cancelar Tarefa",
        danger: true
    });
    if (!ok) return;
    try {
        await CapIAuAPI.cancelConversion(videoId);
        STATE.emit("projectChanged");
        if (window.showToast) window.showToast("Tarefa cancelada.", "info");
    } catch (err) {
        if (window.showToast) window.showToast("Erro ao cancelar tarefa: " + err.message, "error");
    }
};

window.deleteProxy = async function(videoId) {
    const ok = await (window.showConfirmModal || showConfirmModal)({
        title: "Excluir Proxy Físico",
        message: "Deseja excluir o arquivo proxy físico e reverter o status deste vídeo?",
        confirmText: "Excluir Proxy",
        danger: true
    });
    if (!ok) return;
    try {
        await CapIAuAPI.deleteVideoProxy(videoId);
        STATE.emit("projectChanged");
        if (window.showToast) window.showToast("Proxy físico excluído.", "info");
    } catch (err) {
        if (window.showToast) window.showToast("Erro ao excluir proxy: " + err.message, "error");
    }
};

window.deleteDocument = async function(docId) {
    const ok = await (window.showConfirmModal || showConfirmModal)({
        title: "Remover Documento",
        message: "Tem certeza que deseja remover este documento? Seus dados indexados no Qdrant também serão excluídos!",
        confirmText: "Remover Documento",
        danger: true
    });
    if (!ok) return;
    try {
        await CapIAuAPI.deleteDocument(docId, STATE.currentProjectId);
        STATE.emit("projectChanged");
        if (window.showToast) window.showToast("Documento removido.", "info");
    } catch (err) {
        if (window.showToast) window.showToast("Erro ao excluir documento: " + err.message, "error");
    }
};

const SCRIPT_STRATEGY_LABELS = {
    fdx: "estrutura do arquivo .fdx",
    fountain: "Fountain (INT./EXT. e cabeçalhos forçados)",
    sluglines: "cabeçalhos INT./EXT.",
    cena_numerada: "cenas numeradas (CENA N)",
    markdown: "títulos Markdown",
    caps_isolado: "linhas em maiúsculas isoladas",
    llm: "análise por IA",
    prose: "nenhum padrão de cena (documento em prosa)",
};

/** Orquestra o preview (sem custo) → confirmação do usuário → disparo da extração.
 * Nunca chama a extração de verdade sem o usuário ver antes o que foi detectado —
 * um erro de detecção vira uma conferência de 5 segundos, não uma estrutura ruim
 * gravada em silêncio. */
window.startScriptExtraction = async function(docId, filename) {
    const lib = window.libraryInstance;
    if (!lib) return;
    const projectId = STATE.currentProjectId;

    let preview;
    try {
        preview = await CapIAuAPI.fetchStructurePreview(docId, projectId, false);
    } catch (e) {
        alert("Erro ao analisar o formato do roteiro: " + e.message);
        return;
    }

    if (preview.needs_review || preview.strategy === "prose") {
        const tryLLM = await showConfirmModal({
            title: "Padrão de Cenas não Identificado",
            message: `Não identifiquei com confiança um padrão de cenas em "${filename}" (${SCRIPT_STRATEGY_LABELS[preview.strategy] || preview.strategy}).\n\nQuer que a IA tente identificar o formato antes de decidir (1 chamada de custo baixo)?`,
            confirmText: "Consultar IA",
            cancelText: "Não Consultar",
            danger: false
        });
        if (tryLLM) {
            try {
                preview = await CapIAuAPI.fetchStructurePreview(docId, projectId, true);
            } catch (e) {
                alert("Erro ao consultar a IA para identificar o formato: " + e.message);
                return;
            }
        }
    }

    const strategyLabel = SCRIPT_STRATEGY_LABELS[preview.strategy] || preview.strategy;
    let message;
    if (preview.strategy === "prose" || preview.scene_count === 0) {
        message = `"${filename}" não parece ter estrutura de cenas reconhecível (${strategyLabel}). ` +
            `Nenhuma cena será extraída nesta rodada.\n\nContinuar mesmo assim?`;
    } else {
        const sample = (preview.sample || []).map(s => `  ${s.number}. ${s.heading || "(sem título)"}`).join("\n");
        message = `Detectei ${preview.scene_count} cena(s) em "${filename}" pelo padrão de ${strategyLabel}` +
            (preview.needs_review ? " (confiança baixa — vale conferir o resultado depois)" : "") + ".\n\n" +
            (sample ? `Primeiras cenas:\n${sample}\n\n` : "") +
            `Confirma a extração? Isso gasta algumas chamadas de IA (uma por trecho do roteiro; reaproveita o resultado se o texto não mudar).`;
    }
    const okExtract = await showConfirmModal({
        title: "Extração de Cenas do Roteiro",
        message: message,
        confirmText: "Confirmar Extração",
        cancelText: "Cancelar",
        danger: false
    });
    if (!okExtract) return;

    let result;
    try {
        result = await CapIAuAPI.extractDocStructure(docId, projectId, false);
    } catch (e) {
        alert("Erro de rede ao iniciar a extração.");
        return;
    }

    if (result.status === 409) {
        alert("Já existe uma extração deste roteiro em andamento — acompanhe na aba Tarefas.");
        return;
    }
    if (!result.ok) {
        const detail = result.body && result.body.detail;
        alert("Erro ao iniciar a extração: " + (typeof detail === "string" ? detail : JSON.stringify(detail || result.body)));
        return;
    }

    alert("Extração iniciada — acompanhe o progresso na aba Tarefas.");
    lib.pollExtraction(docId, 30);
};

window.closeScriptStructure = function() {
    const section = document.getElementById("script-structure");
    if (section) {
        section.style.display = "none";
        section.innerHTML = "";
    }
};

window.applySceneCuration = async function(status, all = false) {
    const section = document.getElementById("script-structure");
    if (!section) return;
    const checks = section.querySelectorAll(".curation-scene-check" + (all ? "" : ":checked"));
    const ids = Array.from(checks).map(c => Number(c.dataset.sceneId));
    if (ids.length === 0) {
        alert("Nenhuma cena selecionada.");
        return;
    }
    const docId = Number(section.dataset.docId);
    try {
        await CapIAuAPI.bulkSceneStatus(STATE.currentProjectId, ids, status);
        window.libraryInstance.showScriptStructure(docId);
        window.libraryInstance.refreshExtractionBadge(docId);
    } catch (e) {
        alert("Erro ao atualizar cenas: " + e.message);
    }
};

window.isLibraryAllExpanded = false;

window.globalToggleExpandCollapseAll = function(explicitState) {
    const expandBtn = document.getElementById("btn-expand-all");
    const targetState = (explicitState !== undefined) ? explicitState : !window.isLibraryAllExpanded;
    window.isLibraryAllExpanded = targetState;

    if (expandBtn) {
        expandBtn.title = targetState ? "Recolher todas as pastas" : "Expandir todas as pastas";
        animateStreamToggle(expandBtn, targetState, () => {
            window.globalExpandCollapseAll(targetState, true);
        });
    } else {
        window.globalExpandCollapseAll(targetState);
    }
};

window.globalExpandCollapseAll = function(expand, skipBtnAnimation = false) {
    window.isLibraryAllExpanded = expand;
    const expandBtn = document.getElementById("btn-expand-all");
    if (expandBtn && !skipBtnAnimation) {
        expandBtn.classList.remove("state-collapsed", "state-expanded");
        expandBtn.classList.add(expand ? "state-expanded" : "state-collapsed");
        expandBtn.title = expand ? "Recolher todas as pastas" : "Expandir todas as pastas";
        const vp = expandBtn.querySelector(".stream-viewport");
        if (vp) {
            const finalPath = expand ? ARROW_UP_PATH : ARROW_DOWN_PATH;
            vp.innerHTML = `<svg class="arrow-svg" viewBox="0 0 16 16"><path d="${finalPath}" /></svg>`;
        }
    }

    collectFolderPaths(lastRenderedTree, [], null, expand).forEach(fp => {
        if (expand) openFoldersSet.add(fp);
        else openFoldersSet.delete(fp);
    });

    virtualEmptyFolders.forEach(fp => {
        if (expand) openFoldersSet.add(fp);
        else openFoldersSet.delete(fp);
    });

    saveOpenFoldersState();
    if (window.libraryInstance) window.libraryInstance.scheduleRenderMedia();
};

window.expandCollapseAllSubfolders = function(folderPath, expand) {
    collectFolderPaths(lastRenderedTree, [], folderPath).forEach(fp => {
        if (expand) openFoldersSet.add(fp);
        else openFoldersSet.delete(fp);
    });

    virtualEmptyFolders.forEach(fp => {
        if (fp === folderPath || fp.startsWith(folderPath + "/")) {
            if (expand) openFoldersSet.add(fp);
            else openFoldersSet.delete(fp);
        }
    });

    saveOpenFoldersState();
    if (window.libraryInstance) window.libraryInstance.scheduleRenderMedia();
};

export function formatShortDuration(sec) {
    if (!sec || isNaN(sec) || sec <= 0) return "0:00";
    const s = Math.floor(sec);
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const secs = s % 60;
    if (hrs > 0) {
        return `${hrs}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
    }
    return `${mins}:${secs.toString().padStart(2, '0')}`;
}

// ── GERENCIADOR DE INTERAÇÃO DA GALERIA CLEAN (SINGLETON HOVER, SCRUB & HUD) ────
export class GalleryInteractionController {
    constructor() {
        this.hoverVideo = null;
        this.activeItem = null;
        this.hoverTimer = null;
        this.ctrlHeldTimer = null;
        this.ctrlScanInterval = null;
        this.altSlideshowInterval = null;
        this.altIdleTimer = null;
        this.isCtrlScrubbing = false;
        this.isAltInspecting = false;
        this.shiftHud = null;
        this.currentScrubTime = 0;
        this.hqUpgradeTimer = null;
        this.prefetchedCrucials = new Set();

        this.initSingletonElements();
        this.bindGlobalEvents();
    }

    getShiftHud(targetDoc = (typeof document !== "undefined" ? document : null)) {
        if (!targetDoc) return null;
        let hud = targetDoc.getElementById("gallery-shift-hud");
        if (!hud) {
            hud = targetDoc.createElement("div");
            hud.id = "gallery-shift-hud";
            hud.className = "gallery-shift-hud";
            hud.style.display = "none";
            if (targetDoc.body && typeof targetDoc.body.appendChild === "function") {
                targetDoc.body.appendChild(hud);
            }
        }
        return hud;
    }

    hideShiftHud() {
        if (this.shiftHud) {
            this.shiftHud.style.display = "none";
        }
        const mainHud = (typeof document !== "undefined") ? document.getElementById("gallery-shift-hud") : null;
        if (mainHud) mainHud.style.display = "none";

        if (typeof window !== "undefined" && window.popoutWindows) {
            Object.values(window.popoutWindows).forEach(win => {
                try {
                    if (win && !win.closed && win.document) {
                        const popHud = win.document.getElementById("gallery-shift-hud");
                        if (popHud) popHud.style.display = "none";
                    }
                } catch (_) {}
            });
        }
    }

    initSingletonElements() {
        if (typeof document === "undefined") return;
        
        // HUD Flutuante Desacoplado para Shift + Hover no documento principal
        this.shiftHud = this.getShiftHud(document);

        // Singleton Hover Video Player
        if (!this.hoverVideo) {
            const vid = document.createElement("video");
            vid.className = "gallery-hover-video";
            vid.muted = true;
            vid.playsInline = true;
            vid.autoplay = false;
            vid.loop = false;
            vid.preload = "auto";
            
            const handleLoopReset = () => {
                if (!this.activeItem || !this.activeItem._mediaData || vid.seeking) return;
                const v = this.activeItem._mediaData;
                const start = this.activeItem._effectiveHoverStart ?? (this.activeItem._crucialStart || 0);
                const dur = this.activeItem._hoverLoopDur || 3.5;

                if (v.is_subclip) {
                    const subIn = Number(v.in || 0);
                    const subOut = (v.out !== undefined && v.out !== null) ? Number(v.out) : (subIn + (v.duration || 5));
                    const loopEnd = (dur === "end") ? subOut : Math.min(start + dur, subOut);
                    if (vid.currentTime >= loopEnd - 0.05 || vid.currentTime < start - 0.25) {
                        vid.currentTime = start;
                        if (vid.paused) vid.play().catch(() => {});
                    }
                    if (this.activeItem && vid.style.opacity === "0" && !vid.paused) {
                        vid.style.opacity = "1";
                    }
                    return;
                }

                const maxTime = (v.duration && v.duration > 0) ? v.duration : 5;

                if (dur === "end") {
                    if (vid.currentTime >= maxTime - 0.05) {
                        vid.currentTime = start;
                        if (vid.paused) vid.play().catch(() => {});
                    }
                } else {
                    const loopEnd = Math.min(start + dur, maxTime);
                    if (vid.currentTime >= loopEnd - 0.05) {
                        vid.currentTime = start;
                        if (vid.paused) vid.play().catch(() => {});
                    }
                }
                if (this.activeItem && vid.style.opacity === "0" && !vid.paused) {
                    vid.style.opacity = "1";
                }
            };

            vid.addEventListener("timeupdate", handleLoopReset);
            vid.addEventListener("ended", () => {
                if (!this.activeItem || !this.activeItem._mediaData) return;
                const v = this.activeItem._mediaData;
                const start = this.activeItem._effectiveHoverStart ?? (this.activeItem._crucialStart ?? (v.is_subclip ? Number(v.in || 0) : 0));
                vid.currentTime = start;
                if (vid.paused) vid.play().catch(() => {});
            });

            this.hoverVideo = vid;
        }
    }

    bindGlobalEvents() {
        if (typeof window === "undefined") return;

        window.addEventListener("keyup", (e) => {
            if (e.key === "Control" && this.isCtrlScrubbing) {
                this.stopCtrlScrubbing();
            }
            if (e.key === "Alt" && this.isAltInspecting) {
                this.stopAltInspecting();
            }
            if (e.key === "Shift") {
                this.hideShiftHud();
            }
        });

        window.addEventListener("blur", () => {
            if (this.isCtrlScrubbing) this.stopCtrlScrubbing();
            if (this.isAltInspecting) this.stopAltInspecting();
            this.hideShiftHud();
        });

        window.addEventListener("keydown", (e) => {
            const activeEl = document.activeElement;
            const activeTag = activeEl?.tagName;
            const isTextInput = (activeTag === "INPUT" && activeEl.type !== "range") ||
                                activeTag === "TEXTAREA" ||
                                activeTag === "SELECT" ||
                                activeEl?.isContentEditable;
            if (isTextInput) return;

            if (e.key === "Control" && this.activeItem && !this.isCtrlScrubbing) {
                this.startCtrlScrubbing(this.activeItem);
            }
            if (e.key === "Alt" && this.activeItem && !this.isAltInspecting) {
                this.startAltInspecting(this.activeItem);
            }
            if (e.key === "Shift" && this.activeItem) {
                this.showShiftHud(this.activeItem);
            }

            // Atalho para girar mídia sob hover (R ou Shift+R)
            if (this.activeItem && !e.ctrlKey && !e.metaKey && (e.code === "KeyR" || e.key === "r" || e.key === "R" || (typeof KEYMAP_SERVICE !== "undefined" && KEYMAP_SERVICE?.matches(e, "tools.rotate_media")))) {
                e.preventDefault();
                e.stopPropagation();
                const step = e.shiftKey ? -90 : 90;
                this.rotateActiveItem(step);
            }
        });
    }

    /** Permite interceptar atalhos (como 'R' e 'Shift' no hover) em janelas destacadas (popout). */
    attachToWindow(win) {
        if (!win || win._hasGalleryInteraction) return;
        win._hasGalleryInteraction = true;

        win.addEventListener("keyup", (e) => {
            if (e.key === "Control" && this.isCtrlScrubbing) {
                this.stopCtrlScrubbing();
            }
            if (e.key === "Alt" && this.isAltInspecting) {
                this.stopAltInspecting();
            }
            if (e.key === "Shift") {
                this.hideShiftHud();
            }
        });

        win.addEventListener("blur", () => {
            if (this.isCtrlScrubbing) this.stopCtrlScrubbing();
            if (this.isAltInspecting) this.stopAltInspecting();
            this.hideShiftHud();
        });

        win.addEventListener("keydown", (e) => {
            const activeEl = win.document?.activeElement;
            const activeTag = activeEl?.tagName;
            const isTextInput = (activeTag === "INPUT" && activeEl.type !== "range") ||
                                activeTag === "TEXTAREA" ||
                                activeTag === "SELECT" ||
                                activeEl?.isContentEditable;
            if (isTextInput) return;

            if (e.key === "Control" && this.activeItem && !this.isCtrlScrubbing) {
                this.startCtrlScrubbing(this.activeItem);
            }
            if (e.key === "Alt" && this.activeItem && !this.isAltInspecting) {
                this.startAltInspecting(this.activeItem);
            }
            if (e.key === "Shift" && this.activeItem) {
                this.showShiftHud(this.activeItem);
            }

            if (this.activeItem && !e.ctrlKey && !e.metaKey && (e.code === "KeyR" || e.key === "r" || e.key === "R" || (typeof KEYMAP_SERVICE !== "undefined" && KEYMAP_SERVICE?.matches(e, "tools.rotate_media")))) {
                e.preventDefault();
                e.stopPropagation();
                const step = e.shiftKey ? -90 : 90;
                this.rotateActiveItem(step);
            }
        });
    }

    async rotateActiveItem(step = 90) {
        if (!this.activeItem) return;
        const itemEl = this.activeItem;
        const item = itemEl._mediaData;
        if (!item) return;
        const isVideo = itemEl._mediaKind === "video" || item.duration !== undefined;
        const kind = isVideo ? "video" : "photo";

        try {
            const res = await CapIAuAPI.rotateMedia(kind, item.id, step);
            const newRot = res.rotation;
            item.rotation = newRot;

            // Sincroniza em STATE.allVideos / STATE.allPhotos e activeVideo / activePhoto
            if (kind === "video") {
                const globalV = (STATE.allVideos || []).find(v => String(v.id) === String(item.id));
                if (globalV) globalV.rotation = newRot;
                if (STATE.activeVideo && String(STATE.activeVideo.id) === String(item.id)) {
                    STATE.activeVideo.rotation = newRot;
                }
            } else {
                const globalP = (STATE.allPhotos || []).find(p => String(p.id) === String(item.id));
                if (globalP) globalP.rotation = newRot;
                if (STATE.activePhoto && String(STATE.activePhoto.id) === String(item.id)) {
                    STATE.activePhoto.rotation = newRot;
                }
            }

            // Atualiza classes CSS de rotação no item
            ["rot-90", "rot-180", "rot-270"].forEach(c => itemEl.classList.remove(c));
            if (newRot > 0) itemEl.classList.add(`rot-${newRot}`);

            // Atualiza miniaturas caso o card tenha .media-thumbnail (árvore/lista)
            const cardThumb = itemEl.querySelector(".media-thumbnail, .tree-item-thumbnail");
            if (cardThumb) {
                ["rot-90", "rot-180", "rot-270"].forEach(c => cardThumb.classList.remove(c));
                if (newRot > 0) cardThumb.classList.add(`rot-${newRot}`);
            }

            // Atualiza proporção de aspecto (aspect ratio) no elemento da galeria
            let rawAspect = item._naturalAspect || (isVideo ? (16 / 9) : (4 / 3));
            let displayAspect = rawAspect;
            if (newRot === 90 || newRot === 270) {
                displayAspect = 1 / displayAspect;
            }
            displayAspect = Math.max(0.45, Math.min(2.8, displayAspect));
            itemEl.style.setProperty("--aspect", displayAspect.toFixed(3));

            // Se o hover video singleton estiver anexado e ativo no card, atualiza suas classes
            if (this.hoverVideo) {
                ["rot-90", "rot-180", "rot-270"].forEach(c => this.hoverVideo.classList.remove(c));
                if (newRot > 0) {
                    this.hoverVideo.classList.add(`rot-${newRot}`);
                    this.hoverVideo.dataset.rotation = newRot;
                } else {
                    delete this.hoverVideo.dataset.rotation;
                }
                this.hoverVideo.style.setProperty("--aspect", displayAspect.toFixed(3));
            }

            // Se o Shift-HUD estiver aberto para este card, reexibe com os dados atualizados
            if (this.shiftHud && this.shiftHud.style.display !== "none") {
                this.showShiftHud(itemEl);
            }

            // Emite evento reativo no STATE para sincronizar Source Player e Timeline
            STATE.emit("mediaRotated", {
                mediaType: kind,
                mediaId: item.id,
                rotation: newRot,
                item
            });

            if (typeof window.showToast === "function") {
                window.showToast(`Mídia rotacionada para ${newRot}°!`, "success");
            }
        } catch (err) {
            console.error("Erro ao girar mídia no hover:", err);
            if (typeof window.showToast === "function") {
                window.showToast("Erro ao girar mídia: " + err.message, "error");
            }
        }
    }

    stopAllHover() {
        if (this.hoverTimer) {
            clearTimeout(this.hoverTimer);
            this.hoverTimer = null;
        }
        if (this.hqUpgradeTimer) {
            clearTimeout(this.hqUpgradeTimer);
            this.hqUpgradeTimer = null;
        }
        if (this.ctrlHeldTimer) {
            clearTimeout(this.ctrlHeldTimer);
            this.ctrlHeldTimer = null;
        }
        if (this.ctrlScanInterval) {
            clearInterval(this.ctrlScanInterval);
            this.ctrlScanInterval = null;
        }
        if (this.altSlideshowInterval) {
            clearInterval(this.altSlideshowInterval);
            this.altSlideshowInterval = null;
        }
        if (this.altIdleTimer) {
            clearTimeout(this.altIdleTimer);
            this.altIdleTimer = null;
        }
        if (this.hoverVideo) {
            this.hoverVideo.pause();
            this.hoverVideo.onplaying = null;
            this.hoverVideo.onseeked = null;
            this.hoverVideo.style.opacity = "0";
            this.hoverVideo.removeAttribute("src");
            this.hoverVideo.load();
            this.hoverVideo.className = "gallery-hover-video";
            this.hoverVideo.style.removeProperty("--aspect");
            delete this.hoverVideo.dataset.rotation;
            if (this.hoverVideo.parentNode) {
                this.hoverVideo.parentNode.removeChild(this.hoverVideo);
            }
        }
        this.hideShiftHud();
        if (this.activeItem) {
            this.activeItem.classList.remove("scrubbing");
            const thumbImg = this.activeItem.querySelector(".gallery-thumb-img");
            if (thumbImg) {
                delete thumbImg.dataset.scrubSec;
                delete thumbImg.dataset.quality;
                if (this.activeItem._defaultSrc) {
                    thumbImg.src = this.activeItem._defaultSrc;
                }
            }
            this.activeItem = null;
        }
        this.isCtrlScrubbing = false;
        this.isAltInspecting = false;
    }

    getTargetStart(mediaData) {
        if (!mediaData) return 0;
        if (mediaData.is_subclip) {
            const subIn = Number(mediaData.in || 0);
            if (mediaData.thumbnail_time !== null && mediaData.thumbnail_time !== undefined && !isNaN(mediaData.thumbnail_time)) {
                return parseFloat(mediaData.thumbnail_time);
            }
            return subIn;
        }
        if (mediaData.thumbnail_time !== null && mediaData.thumbnail_time !== undefined && !isNaN(mediaData.thumbnail_time)) {
            return parseFloat(mediaData.thumbnail_time);
        }
        const crucials = Array.isArray(mediaData.crucial_moments) ? mediaData.crucial_moments : [];
        if (crucials.length > 0) {
            const c0 = crucials[0];
            return typeof c0 === "number" ? c0 : (c0?.timestamp ?? 0);
        }
        // Fallback natural perfeitamente alinhado com a miniatura padrão do ingest (10% do clipe, min 1s)
        const dur = mediaData.duration || 0;
        return dur > 0 ? Math.min(dur, Math.max(1.0, dur * 0.1)) : 0;
    }

    getEffectiveStart(mediaData, loopDuration) {
        if (mediaData?.is_subclip) {
            const subIn = Number(mediaData.in || 0);
            const subOut = (mediaData.out !== undefined && mediaData.out !== null) ? Number(mediaData.out) : (subIn + (mediaData.duration || 5));
            const targetStart = this.getTargetStart(mediaData);
            if (loopDuration !== "end" && (subOut - targetStart) < loopDuration) {
                return Math.max(subIn, subOut - loopDuration);
            }
            return targetStart;
        }
        const targetStart = this.getTargetStart(mediaData);
        const duration = mediaData?.duration || 0;
        if (loopDuration !== "end" && (duration - targetStart) < loopDuration) {
            return Math.max(0, duration - loopDuration);
        }
        return targetStart;
    }

    attachItemListeners(itemEl, mediaData) {
        itemEl._mediaData = mediaData;
        itemEl._mediaKind = mediaData._mediaKind || (mediaData.duration !== undefined ? "video" : "photo");

        const crucials = Array.isArray(mediaData.crucial_moments) ? mediaData.crucial_moments : [];
        const targetStart = this.getTargetStart(mediaData);
        itemEl._crucialMoments = crucials;
        itemEl._crucialStart = targetStart;

        const globalLoop = localStorage.getItem("gallery-pref-hover-duration") || "3.5";
        itemEl._hoverLoopDur = mediaData.hover_loop_duration || (globalLoop === "end" ? "end" : parseFloat(globalLoop));

        itemEl.addEventListener("mouseenter", (e) => this.onMouseEnter(itemEl, e));
        itemEl.addEventListener("mousemove", (e) => this.onMouseMove(itemEl, e));
        itemEl.addEventListener("mouseleave", (e) => this.onMouseLeave(itemEl, e));
        
        // Atalho rápido: Ctrl + Shift + Clique grava/remove instante crucial
        itemEl.addEventListener("click", (e) => {
            if (e.ctrlKey && e.shiftKey) {
                this.handleCtrlShiftClick(itemEl, e);
            }
        });
    }

    onMouseEnter(itemEl, e) {
        this.activeItem = itemEl;
        this.currentScrubTime = itemEl._crucialStart || 0;

        if (e.shiftKey) {
            this.showShiftHud(itemEl, e);
        }

        if (itemEl._mediaKind !== "video") return;

        if (e.ctrlKey) {
            this.startCtrlScrubbing(itemEl);
            this.onCtrlMouseMove(itemEl, e);
            return;
        }

        if (e.altKey) {
            this.startAltInspecting(itemEl);
            this.onAltMouseMove(itemEl, e);
            return;
        }

        // Hover play normal com debounce de 180ms
        if (this.hoverTimer) clearTimeout(this.hoverTimer);
        this.hoverTimer = setTimeout(() => {
            if (this.activeItem === itemEl && !this.isCtrlScrubbing && !this.isAltInspecting) {
                this.startHoverVideo(itemEl);
            }
        }, 180);
    }

    onMouseMove(itemEl, e) {
        if (e.shiftKey) {
            this.showShiftHud(itemEl, e);
        } else if (this.shiftHud) {
            this.hideShiftHud();
        }

        if (itemEl._mediaKind !== "video") return;

        if (e.ctrlKey) {
            if (!this.isCtrlScrubbing) this.startCtrlScrubbing(itemEl);
            this.onCtrlMouseMove(itemEl, e);
        } else if (e.altKey) {
            if (!this.isAltInspecting) this.startAltInspecting(itemEl);
            this.onAltMouseMove(itemEl, e);
        } else {
            if (this.isCtrlScrubbing) this.stopCtrlScrubbing();
            if (this.isAltInspecting) this.stopAltInspecting();
        }
    }

    onMouseLeave(itemEl, e = null) {
        if (e && e.relatedTarget && this.shiftHud && (e.relatedTarget === this.shiftHud || (typeof this.shiftHud.contains === "function" && this.shiftHud.contains(e.relatedTarget)))) {
            return;
        }
        if (this.activeItem === itemEl) {
            this.stopAllHover();
        }
    }

    startHoverVideo(itemEl) {
        if (!itemEl || !itemEl._mediaData) return;
        const v = itemEl._mediaData;
        if (!this.hoverVideo) this.initSingletonElements();

        if (this.hoverVideo.parentNode) {
            this.hoverVideo.parentNode.removeChild(this.hoverVideo);
        }

        const globalLoop = localStorage.getItem("gallery-pref-hover-duration") || "3.5";
        const loopDur = itemEl._hoverLoopDur || v.hover_loop_duration || (globalLoop === "end" ? "end" : parseFloat(globalLoop));
        const loopDuration = loopDur === "end" ? "end" : parseFloat(loopDur);
        itemEl._hoverLoopDur = loopDuration;

        const effectiveStart = this.getEffectiveStart(v, loopDuration);
        itemEl._effectiveHoverStart = effectiveStart;

        // Sincroniza classes de rotação (90°, 180°, 270°) tanto no card quanto no elemento singleton
        const rot = (v.rotation || (itemEl._mediaData && itemEl._mediaData.rotation) || 0) % 360;
        ["rot-90", "rot-180", "rot-270"].forEach(c => {
            itemEl.classList.remove(c);
            this.hoverVideo.classList.remove(c);
        });
        if (rot) {
            itemEl.classList.add(`rot-${rot}`);
            this.hoverVideo.classList.add(`rot-${rot}`);
            this.hoverVideo.dataset.rotation = rot;
        } else {
            delete this.hoverVideo.dataset.rotation;
        }

        const curAspect = itemEl.style.getPropertyValue("--aspect");
        if (curAspect) {
            this.hoverVideo.style.setProperty("--aspect", curAspect);
        } else {
            this.hoverVideo.style.removeProperty("--aspect");
        }

        // Previne flash/blink preto: inicia transparente e revela apenas quando os frames começarem a tocar
        this.hoverVideo.style.opacity = "0";
        if (itemEl.ownerDocument && this.hoverVideo.ownerDocument !== itemEl.ownerDocument && typeof itemEl.ownerDocument.adoptNode === "function") {
            try {
                itemEl.ownerDocument.adoptNode(this.hoverVideo);
            } catch (_) {}
        }
        itemEl.appendChild(this.hoverVideo);

        const onFrameReady = () => {
            if (this.activeItem === itemEl) {
                this.hoverVideo.style.opacity = "1";
            }
        };
        this.hoverVideo.onplaying = onFrameReady;
        this.hoverVideo.onseeked = () => {
            if (this.activeItem === itemEl) {
                this.hoverVideo.style.opacity = "1";
            }
        };

        let streamVidId = v.parent_video_id || v.id;
        if (String(streamVidId).startsWith("subclip_")) {
            const subclips = (typeof window.getProjectSubclips === "function") ? window.getProjectSubclips() : [];
            const foundSub = subclips.find(s => String(s.id) === String(streamVidId));
            if (foundSub && foundSub.parent_video_id) {
                streamVidId = foundSub.parent_video_id;
            }
        }

        let proxyPath = (v.proxy_path && (v.proxy_path.startsWith("/") || v.proxy_path.startsWith("http"))) ? v.proxy_path : null;
        if (!proxyPath && v.is_subclip && window.STATE?.allVideos) {
            const parentVid = window.STATE.allVideos.find(x => String(x.id) === String(streamVidId));
            if (parentVid?.proxy_path && (parentVid.proxy_path.startsWith("/") || parentVid.proxy_path.startsWith("http"))) {
                proxyPath = parentVid.proxy_path;
            }
        }
        const streamUrl = proxyPath || `/api/video/${streamVidId}/stream`;

        const currentSrc = this.hoverVideo.getAttribute("src") || this.hoverVideo.src;
        const isSameSource = currentSrc && (currentSrc.endsWith(streamUrl) || currentSrc === streamUrl);

        const seekAndPlay = () => {
            try {
                this.hoverVideo.currentTime = effectiveStart;
            } catch (err) {}
            this.hoverVideo.play().catch(() => {});
        };

        if (!isSameSource) {
            this.hoverVideo.src = streamUrl;
            if (this.hoverVideo.readyState >= 1) {
                seekAndPlay();
            } else {
                this.hoverVideo.addEventListener("loadedmetadata", seekAndPlay, { once: true });
            }
        } else {
            seekAndPlay();
        }
    }

    startCtrlScrubbing(itemEl) {
        this.isCtrlScrubbing = true;
        if (this.hoverVideo && this.hoverVideo.parentNode) {
            this.hoverVideo.pause();
            this.hoverVideo.className = "gallery-hover-video";
            this.hoverVideo.style.removeProperty("--aspect");
            delete this.hoverVideo.dataset.rotation;
            this.hoverVideo.parentNode.removeChild(this.hoverVideo);
        }
        if (this.hoverTimer) {
            clearTimeout(this.hoverTimer);
            this.hoverTimer = null;
        }
        itemEl.classList.add("scrubbing");
    }

    stopCtrlScrubbing() {
        this.isCtrlScrubbing = false;
        if (this.hqUpgradeTimer) {
            clearTimeout(this.hqUpgradeTimer);
            this.hqUpgradeTimer = null;
        }
        if (this.ctrlHeldTimer) clearTimeout(this.ctrlHeldTimer);
        if (this.ctrlScanInterval) clearInterval(this.ctrlScanInterval);
        if (this.activeItem) {
            this.activeItem.classList.remove("scrubbing");
            const thumbImg = this.activeItem.querySelector(".gallery-thumb-img");
            if (thumbImg) {
                delete thumbImg.dataset.scrubSec;
                delete thumbImg.dataset.quality;
                if (this.activeItem._defaultSrc) {
                    thumbImg.src = this.activeItem._defaultSrc;
                }
            }
        }
    }

    onCtrlMouseMove(itemEl, e) {
        const v = itemEl._mediaData;
        const dur = v.duration || 5.0;
        const rect = itemEl.getBoundingClientRect();
        const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        const time = pct * dur;
        this.currentScrubTime = time;

        // Cancela fast scan automático se o usuário moveu o mouse
        if (this.ctrlScanInterval) {
            clearInterval(this.ctrlScanInterval);
            this.ctrlScanInterval = null;
        }

        this.applyScrubFrame(itemEl, time, pct, dur);

        // Se o usuário ficar parado por 2 segundos segurando Ctrl, inicia passagem rápida automática
        if (this.ctrlHeldTimer) clearTimeout(this.ctrlHeldTimer);
        this.ctrlHeldTimer = setTimeout(() => {
            if (this.isCtrlScrubbing && this.activeItem === itemEl) {
                this.startCtrlAutoScan(itemEl);
            }
        }, 2000);
    }

    startCtrlAutoScan(itemEl) {
        const v = itemEl._mediaData;
        const dur = v.duration || 5.0;
        let curTime = this.currentScrubTime || 0;
        const step = Math.max(0.8, dur / 25);

        if (this.ctrlScanInterval) clearInterval(this.ctrlScanInterval);
        this.ctrlScanInterval = setInterval(() => {
            if (!this.isCtrlScrubbing || this.activeItem !== itemEl) {
                clearInterval(this.ctrlScanInterval);
                return;
            }
            curTime += step;
            if (curTime > dur) curTime = 0;
            this.currentScrubTime = curTime;
            const pct = curTime / dur;
            this.applyScrubFrame(itemEl, curTime, pct, dur);
        }, 110);
    }

    startAltInspecting(itemEl) {
        this.isAltInspecting = true;
        if (this.hoverVideo && this.hoverVideo.parentNode) {
            this.hoverVideo.pause();
            this.hoverVideo.className = "gallery-hover-video";
            this.hoverVideo.style.removeProperty("--aspect");
            delete this.hoverVideo.dataset.rotation;
            this.hoverVideo.parentNode.removeChild(this.hoverVideo);
        }
        if (this.hoverTimer) clearTimeout(this.hoverTimer);
        itemEl.classList.add("scrubbing");

        // Pré-carrega antecipadamente as miniaturas HQ de todos os momentos cruciais do vídeo
        this.preloadCrucialHqThumbnails(itemEl);

        // Slideshow automático de momentos cruciais caso parado
        this.startAltSlideshow(itemEl);
    }

    stopAltInspecting() {
        this.isAltInspecting = false;
        if (this.hqUpgradeTimer) {
            clearTimeout(this.hqUpgradeTimer);
            this.hqUpgradeTimer = null;
        }
        if (this.altSlideshowInterval) clearInterval(this.altSlideshowInterval);
        if (this.altIdleTimer) clearTimeout(this.altIdleTimer);
        if (this.activeItem) {
            this.activeItem.classList.remove("scrubbing");
            const thumbImg = this.activeItem.querySelector(".gallery-thumb-img");
            if (thumbImg) {
                delete thumbImg.dataset.scrubSec;
                delete thumbImg.dataset.quality;
                if (this.activeItem._defaultSrc) {
                    thumbImg.src = this.activeItem._defaultSrc;
                }
            }
        }
    }

    onAltMouseMove(itemEl, e) {
        const moments = itemEl._crucialMoments || [];
        if (moments.length === 0) return;

        if (this.altSlideshowInterval) {
            clearInterval(this.altSlideshowInterval);
            this.altSlideshowInterval = null;
        }

        const rect = itemEl.getBoundingClientRect();
        const pct = Math.max(0, Math.min(0.999, (e.clientX - rect.left) / rect.width));
        const idx = Math.floor(pct * moments.length);
        const time = moments[idx];
        this.currentScrubTime = time;

        const dur = itemEl._mediaData.duration || 5.0;
        this.applyScrubFrame(itemEl, time, time / dur, dur);

        // Se ficar parado após mover, reinicia slideshow dos momentos cruciais
        if (this.altIdleTimer) clearTimeout(this.altIdleTimer);
        this.altIdleTimer = setTimeout(() => {
            if (this.isAltInspecting && this.activeItem === itemEl) {
                this.startAltSlideshow(itemEl);
            }
        }, 400);
    }

    startAltSlideshow(itemEl) {
        const moments = itemEl._crucialMoments || [];
        if (moments.length === 0) return;

        const ms = parseInt(localStorage.getItem("gallery-pref-alt-interval")) || 500;
        let idx = 0;
        if (this.altSlideshowInterval) clearInterval(this.altSlideshowInterval);

        this.altSlideshowInterval = setInterval(() => {
            if (!this.isAltInspecting || this.activeItem !== itemEl) {
                clearInterval(this.altSlideshowInterval);
                return;
            }
            const time = moments[idx % moments.length];
            idx++;
            this.currentScrubTime = time;
            const dur = itemEl._mediaData.duration || 5.0;
            // No slideshow de momentos cruciais, requisita HQ imediatamente
            this.applyScrubFrame(itemEl, time, time / dur, dur, { immediateHq: true });
        }, ms);
    }

    applyScrubFrame(itemEl, time, pct, dur, options = {}) {
        itemEl.classList.add("scrubbing");
        const bar = itemEl.querySelector(".gallery-scrub-bar");
        if (bar) bar.style.width = `${(pct * 100).toFixed(1)}%`;

        const tc = itemEl.querySelector(".gallery-scrub-timecode");
        if (tc) tc.textContent = `${formatShortDuration(time)} / ${formatShortDuration(dur)}`;

        const img = itemEl.querySelector(".gallery-thumb-img");
        const media = itemEl._mediaData;
        const videoId = media?.parent_video_id || media?.id;
        if (!img || !videoId) return;

        const subIn = (media?.is_subclip && media?.in !== undefined) ? Number(media.in) : 0;
        const realSec = Math.round(subIn + time);

        // Se o segundo mudou, atualiza para miniatura em baixa qualidade (rápida/instantânea)
        if (img.dataset.scrubSec != realSec) {
            img.dataset.scrubSec = realSec;
            img.dataset.quality = "low";

            // Cancela upgrade HQ anterior pendente
            if (this.hqUpgradeTimer) {
                clearTimeout(this.hqUpgradeTimer);
                this.hqUpgradeTimer = null;
            }

            img.src = `/api/video/${videoId}/thumbnail-at?time=${realSec}&quality=low`;
        }

        // Agenda ou executa a substituição progressiva para Alta Resolução (HQ)
        // Se o usuário permanecer no mesmo frame ou em hover por mais de 160ms, substitui pela melhor!
        const delay = options.immediateHq ? 0 : 160;
        if (img.dataset.quality !== "hq") {
            if (this.hqUpgradeTimer) clearTimeout(this.hqUpgradeTimer);
            this.hqUpgradeTimer = setTimeout(() => {
                this.upgradeToHqThumbnail(itemEl, realSec);
            }, delay);
        }
    }

    upgradeToHqThumbnail(itemEl, targetSec) {
        if (!itemEl || !itemEl._mediaData) return;
        const img = itemEl.querySelector(".gallery-thumb-img");
        if (!img || img.dataset.scrubSec != targetSec) return;
        if (img.dataset.quality === "hq") return;

        const media = itemEl._mediaData;
        const videoId = media.parent_video_id || media.id;
        const hqSrc = `/api/video/${videoId}/thumbnail-at?time=${targetSec}&quality=hq`;

        // Pré-carrega a imagem HQ em memória para transição suave e sem piscar a tela
        const preloader = new Image();
        preloader.onload = () => {
            if (img && img.dataset.scrubSec == targetSec) {
                img.src = hqSrc;
                img.dataset.quality = "hq";
            }
        };
        preloader.src = hqSrc;
    }

    preloadCrucialHqThumbnails(itemEl) {
        const moments = itemEl._crucialMoments || [];
        const media = itemEl._mediaData;
        const videoId = media?.parent_video_id || media?.id;
        if (!videoId || moments.length === 0) return;

        moments.forEach((m) => {
            const sec = Math.round(typeof m === "number" ? m : m.timestamp);
            const key = `${videoId}-${sec}`;
            if (!this.prefetchedCrucials.has(key)) {
                this.prefetchedCrucials.add(key);
                const preloadImg = new Image();
                preloadImg.src = `/api/video/${videoId}/thumbnail-at?time=${sec}&quality=hq`;
            }
        });
    }

    async handleCtrlShiftClick(itemEl, e) {
        e.preventDefault();
        e.stopPropagation();
        const v = itemEl._mediaData;
        if (!v || itemEl._mediaKind !== "video") return;

        const targetTs = this.currentScrubTime !== null && this.currentScrubTime !== undefined
            ? this.currentScrubTime
            : (v.duration ? v.duration * 0.25 : 0);

        try {
            const res = await CapIAuAPI.updateCrucialMoments(v.id, "toggle", targetTs);
            if (res && res.crucial_moments) {
                v.crucial_moments = res.crucial_moments;
                itemEl._crucialMoments = res.crucial_moments;
                itemEl._crucialStart = this.getTargetStart(v);

                let badge = itemEl.querySelector(".gallery-crucial-badge");
                if (res.crucial_moments.length > 0) {
                    if (!badge) {
                        badge = document.createElement("div");
                        badge.className = "gallery-crucial-badge";
                        itemEl.appendChild(badge);
                    }
                    badge.innerHTML = `<i class="fa-solid fa-sparkles"></i> ${res.crucial_moments.length}`;
                    badge.setAttribute("data-tooltip", `${res.crucial_moments.length} momento(s) crucial(is)`);
                } else if (badge) {
                    badge.remove();
                }

                if (window.showToast) {
                    window.showToast(`Momento crucial ${formatShortDuration(targetTs)} atualizado!`, "success");
                }
            }
        } catch (err) {
            console.error("Erro ao salvar momento crucial:", err);
            if (window.showToast) window.showToast("Erro ao salvar momento crucial: " + err.message, "error");
        }
    }

    showShiftHud(itemEl, e = null) {
        if (!itemEl || !itemEl._mediaData) return;
        const targetDoc = itemEl.ownerDocument || (typeof document !== "undefined" ? document : null);
        if (!targetDoc) return;
        const targetWin = targetDoc.defaultView || (typeof window !== "undefined" ? window : globalThis);

        // Oculta HUD de outros documentos para evitar que o card apareça no editor principal
        if (typeof document !== "undefined" && targetDoc !== document) {
            const mainHud = document.getElementById("gallery-shift-hud");
            if (mainHud) mainHud.style.display = "none";
        }
        if (typeof window !== "undefined" && window.popoutWindows) {
            Object.values(window.popoutWindows).forEach(win => {
                try {
                    if (win && !win.closed && win.document && win.document !== targetDoc) {
                        const otherHud = win.document.getElementById("gallery-shift-hud");
                        if (otherHud) otherHud.style.display = "none";
                    }
                } catch (_) {}
            });
        }

        const hud = this.getShiftHud(targetDoc);
        if (!hud) return;
        this.shiftHud = hud;

        const item = itemEl._mediaData;
        const isVideo = itemEl._mediaKind === "video";

        // Preferências do usuário sobre o que mostrar
        const showTitle = localStorage.getItem("gallery-hud-title") !== "false";
        const showKeyword = localStorage.getItem("gallery-hud-keyword") !== "false";
        const showFilename = localStorage.getItem("gallery-hud-filename") !== "false";
        const showSummary = localStorage.getItem("gallery-hud-summary") !== "false";
        const showSpeaker = localStorage.getItem("gallery-hud-speaker") !== "false";
        const showTags = localStorage.getItem("gallery-hud-tags") !== "false";
        const showTech = localStorage.getItem("gallery-hud-tech") !== "false";

        let titleHtml = showTitle ? `<div class="gallery-hud-title">${escapeHtml(item.title || item.filename)}</div>` : "";
        let keywordHtml = "";
        if (showKeyword) {
            const kw = getMediaKeyword(item);
            if (kw) {
                keywordHtml = `<div class="gallery-hud-keyword" style="font-size: var(--fs-10); color: var(--accent); margin-bottom: var(--sp-4); display: flex; align-items: center; gap: var(--sp-4);"><i class="fa-solid fa-tag" style="font-size: var(--fs-8);"></i> <span>${escapeHtml(kw)}</span></div>`;
            }
        }
        let filenameHtml = (showFilename && item.filename && item.filename !== item.title) ? `<div class="gallery-hud-filename">${escapeHtml(item.filename)}</div>` : "";
        
        let metaHtml = "";
        if (showTech) {
            const parts = [];
            if (item.duration) parts.push(`⏱ ${formatShortDuration(item.duration)}`);
            if (item.resolution) parts.push(`📐 ${item.resolution}`);
            if (item.fps) parts.push(`${Math.round(item.fps)} fps`);
            if (item.codec) parts.push(item.codec.toUpperCase());
            if (item.rotation) parts.push(`🔄 ${item.rotation}°`);
            if (parts.length > 0) {
                metaHtml = `<div class="gallery-hud-meta">${parts.map(p => `<span>${p}</span>`).join(" • ")}</div>`;
            }
        }

        let summaryHtml = "";
        if (showSummary && (item.summary || item.description)) {
            summaryHtml = `<div class="gallery-hud-summary">${escapeHtml(item.summary || item.description)}</div>`;
        }

        let tagsHtml = "";
        if (showTags && item.tags) {
            try {
                const parsed = typeof item.tags === "string" ? JSON.parse(item.tags) : item.tags;
                if (Array.isArray(parsed) && parsed.length > 0) {
                    tagsHtml = `<div class="gallery-hud-tags">` + parsed.slice(0, 5).map(t => {
                        return `<span class="media-tag-chip">${escapeHtml(t)}</span>`;
                    }).join("") + `</div>`;
                }
            } catch (err) {}
        }

        let actionsHtml = `
            <div class="gallery-hud-actions">
                <button class="gallery-hud-btn btn-hud-rotate" title="Girar +90° [R] / -90° [Shift+R]"><i class="fa-solid fa-rotate-right"></i> Girar (R)</button>
                ${isVideo ? `<button class="gallery-hud-btn btn-hud-crucial" title="Adicionar Momento Crucial"><i class="fa-solid fa-sparkles"></i> Crucial</button>` : ''}
                <button class="gallery-hud-btn btn-hud-open" title="Abrir"><i class="fa-solid fa-expand"></i> Abrir</button>
            </div>
        `;

        this.shiftHud.innerHTML = `
            ${titleHtml}
            ${keywordHtml}
            ${filenameHtml}
            ${metaHtml}
            ${summaryHtml}
            ${tagsHtml}
            ${actionsHtml}
        `;

        // Posiciona desacoplado próximo ao item na janela correta (popout ou principal)
        const rect = (typeof itemEl.getBoundingClientRect === "function")
            ? itemEl.getBoundingClientRect()
            : { top: 0, bottom: 0, left: 0, right: 0 };
        let top = rect.bottom + 6;
        let left = rect.left;

        const maxH = targetWin.innerHeight || 800;
        const maxW = targetWin.innerWidth || 1200;

        this.shiftHud.style.visibility = "hidden";
        this.shiftHud.style.display = "block";
        const hudH = this.shiftHud.offsetHeight || 180;
        const hudW = this.shiftHud.offsetWidth || 300;

        if (top + hudH > maxH - 10) {
            top = Math.max(10, rect.top - hudH - 6);
        }
        if (left + hudW > maxW - 10) {
            left = Math.max(10, maxW - hudW - 10);
        }
        left = Math.max(10, left);
        top = Math.max(10, top);

        this.shiftHud.style.top = `${top}px`;
        this.shiftHud.style.left = `${left}px`;
        this.shiftHud.style.visibility = "visible";

        // Manter HUD aberto caso o cursor navegue para dentro dele
        this.shiftHud.onmouseleave = (ev) => {
            if (ev && ev.relatedTarget && (ev.relatedTarget === itemEl || (typeof itemEl.contains === "function" && itemEl.contains(ev.relatedTarget)))) {
                return;
            }
            this.hideShiftHud();
        };

        // Listeners dos botões do HUD
        const btnRotate = this.shiftHud.querySelector(".btn-hud-rotate");
        if (btnRotate) {
            btnRotate.onclick = async (ev) => {
                ev.stopPropagation();
                await this.rotateActiveItem(ev.shiftKey ? -90 : 90);
                this.hideShiftHud();
            };
        }

        const btnCrucial = this.shiftHud.querySelector(".btn-hud-crucial");
        if (btnCrucial) {
            btnCrucial.onclick = async (ev) => {
                ev.stopPropagation();
                await this.handleCtrlShiftClick(itemEl, ev);
                this.hideShiftHud();
            };
        }

        const btnOpen = this.shiftHud.querySelector(".btn-hud-open");
        if (btnOpen) {
            btnOpen.onclick = (ev) => {
                ev.stopPropagation();
                this.hideShiftHud();
                if (isVideo) {
                    STATE.activeVideo = item;
                    window.activeFocusedPlayer = "source";
                } else {
                    STATE.activePhoto = item;
                }
            };
        }
    }
}

if (typeof window !== "undefined") {
    window.GalleryInteractionController = GalleryInteractionController;
}

export class LibraryManager {
    constructor() {
        window.libraryInstance = this;
        this.mediaTreeListEl = document.getElementById("media-tree-list") || document.getElementById("video-list");
        this.videoListEl = this.mediaTreeListEl;
        this.photoListEl = this.mediaTreeListEl;
        this.docsListEl = document.getElementById("doc-list");
        this.btnScan = document.getElementById("btn-scan");
        this.btnImportExternal = document.getElementById("btn-import-external");
        this.btnOpenProxies = document.getElementById("btn-open-proxies");
        this.btnRetryFailed = document.getElementById("btn-retry-failed");
        this.btnTranscribeAll = document.getElementById("btn-transcribe-all");
        
        // Lightbox
        this.lightbox = document.getElementById("photo-viewer-modal");
        this.lightboxImg = document.getElementById("photo-viewer-img");
        this.lightboxTitle = document.getElementById("photo-viewer-title");
        this.lightboxDesc = document.getElementById("photo-viewer-desc");
        this.lightboxTags = document.getElementById("photo-viewer-tags");
        this.lightboxFaces = document.getElementById("photo-viewer-overlay-container");
        this.btnPrevPhoto = document.getElementById("btn-prev-photo");
        this.btnNextPhoto = document.getElementById("btn-next-photo");
        this.btnZoomPhoto = document.getElementById("btn-zoom-photo");
        this.lightboxCounter = document.getElementById("photo-viewer-counter");
        this.btnAnalyzePhoto = document.getElementById("btn-analyze-photo-vision");
        this.isPhotoZoomed = false;

        // Estado do Filtro de Falhas & Seleção
        this.isFailedFilterActive = false;
        this.selectedFailedIds = new Set();
        this.tabScrollPositions = {};

        this.init();
    }

    getScrollContainer() {
        let container = (this.activeDoc || document).querySelector("#sidebar-left .sidebar-content.scrollable");
        if (!container && typeof document !== "undefined") {
            container = document.querySelector("#sidebar-left .sidebar-content.scrollable");
        }
        if (!container && window.popoutWindows && window.popoutWindows["sidebar-left"] && !window.popoutWindows["sidebar-left"].closed) {
            container = window.popoutWindows["sidebar-left"].document?.querySelector("#sidebar-left .sidebar-content.scrollable");
        }
        return container || null;
    }

    saveTabScrollPosition(tabId, scrollPos) {
        if (!tabId) return;
        if (scrollPos === undefined || scrollPos === null) {
            const container = this.getScrollContainer();
            scrollPos = container ? container.scrollTop : 0;
        }
        this.tabScrollPositions = this.tabScrollPositions || {};
        this.tabScrollPositions[tabId] = scrollPos;
        window._libraryTabScrollPositions = this.tabScrollPositions;
    }

    restoreTabScrollPosition(tabId, container = null) {
        if (!tabId) return;
        const cont = container || this.getScrollContainer();
        if (!cont) return;
        const target = (this.tabScrollPositions && this.tabScrollPositions[tabId] !== undefined)
            ? this.tabScrollPositions[tabId]
            : (window._libraryTabScrollPositions?.[tabId] || 0);

        const win = cont?.ownerDocument?.defaultView || window;
        cont.scrollTop = target;
        win.requestAnimationFrame(() => {
            cont.scrollTop = target;
            win.requestAnimationFrame(() => {
                cont.scrollTop = target;
            });
        });
    }

    attachScrollListener(container = null) {
        const cont = container || this.getScrollContainer();
        if (!cont || cont._hasLibraryScrollListener) return;
        cont._hasLibraryScrollListener = true;
        cont.addEventListener("scroll", () => {
            const doc = cont.ownerDocument || document;
            const activeTabEl = doc.querySelector("#sidebar-left .tab-content.active");
            const tabId = activeTabEl ? activeTabEl.id : (doc.getElementById("sidebar-left")?.getAttribute("data-active-tab") || "tab-media");
            if (tabId) {
                this.saveTabScrollPosition(tabId, cont.scrollTop);
            }
        }, { passive: true });
    }

    attachWheelZoomListener(targetDoc = (this.activeDoc || document)) {
        if (!targetDoc) return;

        const handleWheel = (e) => {
            if (!e.shiftKey) return;

            const target = e.target;
            if (!target) return;

            // Se o ponteiro estiver em hover no índice (calha ou tooltip), delega para o índice
            const scrollIndex = this.scrollIndexTracker || window.libraryScrollIndex;
            if (scrollIndex && typeof scrollIndex.isPointerOnIndex === "function" && scrollIndex.isPointerOnIndex(e)) {
                scrollIndex.handleWheel(e);
                return;
            }

            // Verifica se o evento ocorreu dentro do container/grid da Biblioteca de Mídias
            const isInsideMedia = target.closest("#tab-media, #media-tree-list, #video-list, #photo-list, .library-tree-list, .media-card, .zoom-container, #library-zoom-slider");
            if (!isInsideMedia) {
                const activeTab = (targetDoc || document).querySelector("#sidebar-left .tab-content.active")?.id;
                const isMediaTabActive = activeTab === "tab-media" || activeTab === "tab-videos" || activeTab === "tab-photos";
                const isInsideSidebar = target.closest("#sidebar-left");
                if (!isMediaTabActive || !isInsideSidebar) {
                    return;
                }
            }

            if (typeof isAnyModalOpen === "function" && isAnyModalOpen(targetDoc)) {
                return;
            }

            // Impede o scroll nativo (horizontal ou vertical) do navegador
            e.preventDefault();
            e.stopPropagation();

            const delta = e.deltaY !== 0 ? e.deltaY : e.deltaX;
            if (delta === 0) return;

            const currentZoom = parseInt(localStorage.getItem("lib-pref-zoom"), 10) || 80;
            const step = delta < 0 ? 10 : -10;
            const newZoom = Math.max(30, Math.min(300, currentZoom + step));

            if (typeof this.setZoomValue === "function") {
                this.setZoomValue(newZoom);
            } else if (typeof window.setLibraryZoomValue === "function") {
                window.setLibraryZoomValue(newZoom);
            }
        };

        const targetElements = targetDoc.querySelectorAll("#sidebar-left, #sidebar-left .sidebar-content.scrollable, #tab-media, #media-tree-list, .library-tree-list");
        targetElements.forEach(el => {
            if (el && !el._hasLibraryWheelZoomListener) {
                el._hasLibraryWheelZoomListener = true;
                el.addEventListener("wheel", handleWheel, { passive: false });
            }
        });
    }

    onPopoutReady(win) {
        if (!win || !win.document) return;
        this.activeDoc = win.document;
        this.activeWindow = win;
        this.mediaTreeListEl = win.document.getElementById("media-tree-list") || win.document.getElementById("video-list") || this.mediaTreeListEl;
        this.videoListEl = this.mediaTreeListEl;
        this.photoListEl = this.mediaTreeListEl;
        this.docsListEl = win.document.getElementById("doc-list") || this.docsListEl;

        const savedZoom = parseInt(localStorage.getItem("lib-pref-zoom"), 10) || 80;
        if (typeof this.setZoomValue === "function") {
            this.setZoomValue(savedZoom);
        }
        const savedMode = localStorage.getItem("lib-pref-view-mode") || "list";
        if (typeof this.setViewMode === "function") {
            this.setViewMode(savedMode);
        }
        if (typeof this.applyDisplayClasses === "function") {
            this.applyDisplayClasses();
        }
        this.attachScrollListener(win.document.querySelector("#sidebar-left .sidebar-content.scrollable"));
        this.attachWheelZoomListener(win.document);

        // Conecta o controller de eventos avançados (hover play, Ctrl scrub, Alt momentos, Shift HUD) à janela destacada
        if (!window._galleryController) {
            window._galleryController = new GalleryInteractionController();
        }
        window._galleryController.attachToWindow(win);

        // Reposiciona o dropdown de opções de exibição e ordenação para a janela popout
        if (typeof this.onPopoutDisplaySettings === "function") {
            this.onPopoutDisplaySettings(win);
        }
        if (typeof this.onPopoutLibrarySort === "function") {
            this.onPopoutLibrarySort(win);
        }
    }

    onPopoutRestored() {
        if (window._galleryController) {
            window._galleryController.hideShiftHud();
        }
        if (typeof this.onRestoreLibrarySort === "function") {
            this.onRestoreLibrarySort();
        }
        this.activeDoc = document;
        this.activeWindow = window;
        this.mediaTreeListEl = document.getElementById("media-tree-list") || document.getElementById("video-list") || this.mediaTreeListEl;
        this.videoListEl = this.mediaTreeListEl;
        this.photoListEl = this.mediaTreeListEl;
        this.docsListEl = document.getElementById("doc-list") || this.docsListEl;

        const savedZoom = parseInt(localStorage.getItem("lib-pref-zoom"), 10) || 80;
        if (typeof this.setZoomValue === "function") {
            this.setZoomValue(savedZoom);
        }
        const savedMode = localStorage.getItem("lib-pref-view-mode") || "list";
        if (typeof this.setViewMode === "function") {
            this.setViewMode(savedMode);
        }
        if (typeof this.applyDisplayClasses === "function") {
            this.applyDisplayClasses();
        }
        this.attachScrollListener();
        this.attachWheelZoomListener(document);

        // Restaura o dropdown de opções de exibição para a janela principal
        if (typeof this.onRestoreDisplaySettings === "function") {
            this.onRestoreDisplaySettings();
        }
    }

    init() {
        if (!window._galleryController) {
            window._galleryController = new GalleryInteractionController();
        }
        this.attachScrollListener();
        this.attachWheelZoomListener();
        STATE.on("videosUpdated", (videos) => this.renderVideos(videos));
        STATE.on("photosUpdated", (photos) => this.renderPhotos(photos));
        STATE.on("projectChanged", () => { this.reloadData(); this.loadTriageReviewThreshold(); });
        this.loadTriageReviewThreshold();
        this.reloadData();
        this.scrollIndexTracker = new LibraryScrollIndexTracker();
        STATE.on("leftTabChanged", (tabId) => {
            this.updateSearchPlaceholder(tabId);
            this.scrollIndexTracker?.hide();
        });
        STATE.on("activeVideoChanged", (video) => {
            getAllLibraryDocuments().forEach(doc => {
                try {
                    doc.querySelectorAll(".media-card.tree-file-item:not(.photo-item)").forEach(el => {
                        if (video && el.getAttribute("data-video-id") == video.id) {
                            el.classList.add("active");
                        } else {
                            el.classList.remove("active");
                        }
                    });
                } catch (e) {}
            });
        });
        STATE.on("activePhotoChanged", (photo) => {
            getAllLibraryDocuments().forEach(doc => {
                try {
                    doc.querySelectorAll("[data-photo-id]").forEach(el => {
                        if (photo && el.getAttribute("data-photo-id") == photo.id) {
                            el.classList.add("active");
                        } else {
                            el.classList.remove("active");
                        }
                    });
                } catch (e) {}
            });
        });

        // Chips de filtro rápido de tipo de mídia (Todos, Vídeos, Fotos, Áudios)
        const bindFilterChips = (targetDoc = document) => {
            const chipButtons = targetDoc.querySelectorAll(".media-type-filter-chips .chip-filter");
            chipButtons.forEach(btn => {
                btn.addEventListener("click", () => {
                    const filter = btn.getAttribute("data-type-filter") || "all";
                    this.activeTypeFilter = filter;
                    getAllLibraryDocuments().forEach(d => {
                        try {
                            d.querySelectorAll(".media-type-filter-chips .chip-filter").forEach(b => {
                                if (b.getAttribute("data-type-filter") === filter) {
                                    b.classList.add("active");
                                } else {
                                    b.classList.remove("active");
                                }
                            });
                        } catch (e) {}
                    });
                    this.scheduleRenderMedia();
                });
            });
        };
        bindFilterChips(document);

        if (this.btnScan) this.btnScan.addEventListener("click", () => this.runWatchScan());
        if (this.btnImportExternal) this.btnImportExternal.addEventListener("click", () => this.runImportExternal());
        if (this.btnOpenProxies) this.btnOpenProxies.addEventListener("click", () => this.runOpenProxies());
        if (this.btnRetryFailed) this.btnRetryFailed.addEventListener("click", () => this.runRetryFailed());
        if (this.btnTranscribeAll) this.btnTranscribeAll.addEventListener("click", () => this.triggerTranscribeAll());

        const btnGenWaves = document.getElementById("btn-generate-waveforms");
        if (btnGenWaves) btnGenWaves.addEventListener("click", () => this.triggerGenerateWaveforms());

        const btnReanalyzeFailed = document.getElementById("btn-reanalyze-failed");
        if (btnReanalyzeFailed) btnReanalyzeFailed.addEventListener("click", () => this.handleFailedButtonClick());

        const btnSelectAllFailed = document.getElementById("btn-select-all-failed");
        if (btnSelectAllFailed) btnSelectAllFailed.addEventListener("click", () => this.selectAllFailedMedia());

        const btnDeselectAllFailed = document.getElementById("btn-deselect-all-failed");
        if (btnDeselectAllFailed) btnDeselectAllFailed.addEventListener("click", () => this.deselectAllFailedMedia());

        const btnExitFailedFilter = document.getElementById("btn-exit-failed-filter");
        if (btnExitFailedFilter) btnExitFailedFilter.addEventListener("click", () => {
            this.exitFailedFilter();
            if (window.showToast) window.showToast("Filtro de falhas encerrado. Exibindo todas as mídias.", "info");
        });

        const btnCancelAllAnalyses = document.getElementById("btn-cancel-all-analyses");
        if (btnCancelAllAnalyses) {
            btnCancelAllAnalyses.addEventListener("click", async (e) => {
                const btn = e.currentTarget || btnCancelAllAnalyses;
                const ok = await (window.showConfirmPopover || showConfirmPopover)({
                    targetEl: btn,
                    title: "Cancelar Análises?",
                    message: "Deseja cancelar todas as análises de visão em andamento neste projeto?",
                    confirmText: "Cancelar Todas",
                    danger: true
                });
                if (!ok) return;
                try {
                    const res = await CapIAuAPI.cancelAllAnalyses(STATE.currentProjectId);
                    if (window.showToast) window.showToast(`Cancelamento solicitado para ${res.count || 0} análises!`, "info");
                    this.reloadData();
                    if (window.panelsManager && window.panelsManager.refreshTasks) window.panelsManager.refreshTasks();
                } catch (err) {
                    if (window.showToast) window.showToast("Erro ao cancelar análises: " + err.message, "error");
                }
            });
        }

        const btnBannerReanalyze = document.getElementById("btn-reanalyze-failed-banner");
        if (btnBannerReanalyze) btnBannerReanalyze.addEventListener("click", () => this.handleFailedButtonClick());

        const btnAddMedia = document.getElementById("btn-add-media");
        if (btnAddMedia) {
            btnAddMedia.addEventListener("click", (e) => handleHeaderImportClick(btnAddMedia));
        }

        initColorMatteModal();
        initLibraryDragAndDrop(this);

        // Atalho de teclado global para Desfazer (Ctrl+Z) e Excluir (Delete) ações de biblioteca
        document.addEventListener("keydown", (e) => {
            const tag = document.activeElement?.tagName;
            if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || document.activeElement?.isContentEditable) return;

            // Atalho Delete para excluir a pasta de biblioteca selecionada SOMENTE se o foco estiver na biblioteca
            if (e.key === "Delete" || e.key === "Del") {
                const targetDoc = this.activeDoc || document;
                const activeEl = targetDoc.activeElement || document.activeElement;
                const isInsideSidebarLeft = (e.target && e.target.closest && e.target.closest("#sidebar-left")) || 
                                           (activeEl && activeEl.closest && activeEl.closest("#sidebar-left"));
                
                const hasTimelineSelection = !!(window.TIMELINE_STATE?.selectedClipId || (window.TIMELINE_STATE?.selectedClipIds && window.TIMELINE_STATE.selectedClipIds.size > 0) || window.TIMELINE_STATE?.selectedGap || (window.TIMELINE_STATE?.selectedMarkerIds && window.TIMELINE_STATE.selectedMarkerIds.size > 0));
                
                if (isInsideSidebarLeft && !hasTimelineSelection && window.selectedLibraryFolder && window.selectedLibraryFolder.path && window.selectedLibraryFolder.path !== "root") {
                    e.preventDefault();
                    e.stopPropagation();
                    confirmDeleteVirtualFolder(window.selectedLibraryFolder.path, window.selectedLibraryFolder.name);
                    return;
                }
            }

            if ((e.ctrlKey || e.metaKey) && e.key && e.key.toLowerCase() === "z" && !e.shiftKey) {
                if (handleLibraryUndo()) {
                    e.preventDefault();
                    e.stopPropagation();
                    return;
                }
            }

            if (this.isFailedFilterActive && (e.key === "Escape" || ((e.ctrlKey || e.metaKey) && e.key && e.key.toLowerCase() === "z"))) {
                e.preventDefault();
                this.exitFailedFilter();
                if (window.showToast) window.showToast("Filtro de falhas encerrado. Exibindo todas as mídias.", "info");
            }
        });

        this.checkFailedMediaCount();

        // Document uploading
        const btnUploadDoc = document.getElementById("btn-upload-doc");
        const docFileInput = document.getElementById("doc-file-input");
        const docTypeSelector = document.getElementById("doc-type-selector");
        if (btnUploadDoc && docFileInput) {
            btnUploadDoc.addEventListener("click", () => docFileInput.click());
            docFileInput.addEventListener("change", async (e) => {
                const file = e.target.files[0];
                if (!file) return;

                const docType = docTypeSelector ? docTypeSelector.value : "other";

                const postDoc = (replaceDocId) => {
                    const formData = new FormData();
                    formData.append("file", file);
                    let url = `/api/project/${STATE.currentProjectId}/docs?doc_type=${docType}`;
                    if (replaceDocId) url += `&replace_doc_id=${replaceDocId}`;
                    return fetch(url, { method: "POST", body: formData });
                };

                // detail vem string (erros antigos: PDF sem pypdf, formato nao suportado...)
                // ou objeto {reason, existing_id, existing_filename, message} nos 409 de dedupe (P1.2)
                const errorMessage = (body) => {
                    const d = body && body.detail;
                    if (!d) return "Desconhecido";
                    return typeof d === "string" ? d : (d.message || JSON.stringify(d));
                };

                try {
                    let response = await postDoc();
                    let body = await response.json().catch(() => ({}));

                    // Possível nova versão: só este caso oferece substituir (identical/same_content
                    // caem no alerta genérico abaixo — não há o que substituir, já existe igual).
                    if (response.status === 409 && body.detail && body.detail.reason === "near_version") {
                        const info = body.detail;
                        const pct = Math.round((info.similarity || 0) * 100);
                        const wantsReplace = await showConfirmModal({
                            title: "Nova Versão Detectada",
                            message: `Parece uma nova versão de "${info.existing_filename}" (${pct}% parecido).\n\nSubstituir? Os trechos antigos saem da busca e do chat.`,
                            confirmText: "Substituir Versão",
                            cancelText: "Cancelar",
                            danger: true
                        });
                        if (wantsReplace) {
                            response = await postDoc(info.existing_id);
                            body = await response.json().catch(() => ({}));
                        }
                    }

                    if (response.ok) {
                        alert("Documento importado e indexado no Qdrant com sucesso!");
                        this.loadDocuments();
                    } else {
                        alert("Erro ao importar: " + errorMessage(body));
                    }
                } catch(err) {
                    alert("Erro de rede ao importar documento.");
                }
                docFileInput.value = "";
            });
        }

        // Lightbox controls
        if (this.lightbox) {
            const btnClosePhotoModal = document.getElementById("btn-close-photo-modal");
            const btnClosePhotoViewer = document.getElementById("btn-close-photo-viewer");
            if (btnClosePhotoModal) btnClosePhotoModal.addEventListener("click", () => this.closeLightbox());
            if (btnClosePhotoViewer) btnClosePhotoViewer.addEventListener("click", () => this.closeLightbox());
            
            this.lightbox.addEventListener("click", (e) => {
                if (e.target === this.lightbox) this.closeLightbox();
            });
        }
        if (this.btnPrevPhoto) this.btnPrevPhoto.addEventListener("click", () => this.navigatePhoto(-1));
        if (this.btnNextPhoto) this.btnNextPhoto.addEventListener("click", () => this.navigatePhoto(1));

        if (this.btnZoomPhoto) {
            this.btnZoomPhoto.addEventListener("click", (e) => this.toggleZoom(e));
        }
        if (this.lightboxImg) {
            this.lightboxImg.addEventListener("click", (e) => this.toggleZoom(e));
        }
        if (this.btnAnalyzePhoto) {
            this.btnAnalyzePhoto.addEventListener("click", () => this.analyzeCurrentPhoto());
        }

        // Correção de categoria da foto (E2.C2) — propaga para a rajada no backend
        const photoCategorySelect = document.getElementById("photo-viewer-category");
        if (photoCategorySelect) {
            photoCategorySelect.addEventListener("change", async () => {
                const photo = this.currentLightboxPhoto;
                const newCategory = photoCategorySelect.value;
                if (!photo || !newCategory) return;
                try {
                    const res = await CapIAuAPI.updatePhotoCategory(photo.id, newCategory);
                    const group = photo.burst_group_id;
                    (STATE.allPhotos || []).forEach(p => {
                        if (p.id === photo.id || (group != null && p.burst_group_id === group)) {
                            p.category = res.category;
                            p.category_confidence = 1.0;
                        }
                    });
                    const confEl = document.getElementById("photo-viewer-category-conf");
                    if (confEl) {
                        confEl.textContent = res.updated_count > 1
                            ? `confirmada (${res.updated_count} fotos da rajada)`
                            : "confirmada por você";
                    }
                    STATE.emit("photosUpdated", STATE.allPhotos);
                } catch (e) {
                    alert("Erro ao corrigir categoria: " + e.message);
                    photoCategorySelect.value = photo.category || "";
                }
            });
        }

        this.initPhotoZoomControls();

        const btnPhotoViewerSimilar = document.getElementById("btn-photo-viewer-similar");
        if (btnPhotoViewerSimilar) {
            btnPhotoViewerSimilar.addEventListener("click", () => {
                const photo = this.currentLightboxPhoto || (STATE.currentPhotoList || [])[STATE.currentPhotoIndex];
                if (!photo || !window.showSimilarMedia) return;
                this.closeLightbox();
                window.showSimilarMedia("photo", photo.id, { label: photo.title || photo.filename });
            });
        }

        const btnAddPhotoTimeline = document.getElementById("btn-add-photo-timeline");
        if (btnAddPhotoTimeline) {
            btnAddPhotoTimeline.addEventListener("click", () => {
                const photo = this.currentLightboxPhoto || (STATE.currentPhotoList || [])[STATE.currentPhotoIndex];
                if (!photo || !window.TIMELINE_STATE) return;
                const durInput = document.getElementById("photo-viewer-duration");
                const durationSec = durInput ? parseFloat(durInput.value) : undefined;
                window.TIMELINE_STATE.addPhotoCut(photo.id, { durationSec });
            });
        }

        document.addEventListener("keydown", (e) => {
            if (this.lightbox && this.lightbox.style.display === "flex") {
                if (e.key === "ArrowLeft") this.navigatePhoto(-1);
                if (e.key === "ArrowRight") this.navigatePhoto(1);
                if (e.key === "Escape") this.closeLightbox();
            }
        });

        // Configurações de exibição de mídias (Dropdown)
        const btnDisplaySettings = document.getElementById("btn-library-display-settings");
        const settingsDropdown = document.getElementById("library-display-settings-dropdown");
        
        if (btnDisplaySettings && settingsDropdown) {
            this.settingsDropdownEl = settingsDropdown;

            // Função para configurar os submenus customizados (.nle-custom-select)
            const setupCustomSelects = (dropdownEl) => {
                if (!dropdownEl) return;

                dropdownEl.querySelectorAll(".nle-custom-select").forEach(container => {
                    const selectId = container.getAttribute("data-select-id");
                    const trigger = container.querySelector(".nle-custom-select-trigger");
                    const valSpan = container.querySelector(".nle-custom-select-val");
                    const hiddenSelect = container.querySelector(`select#${selectId}`) || dropdownEl.querySelector(`select#${selectId}`);
                    const options = container.querySelectorAll(".nle-custom-select-option");

                    const syncFromSelect = () => {
                        if (!hiddenSelect) return;
                        const currentVal = String(hiddenSelect.value);
                        let matched = false;
                        options.forEach(opt => {
                            const optVal = opt.getAttribute("data-val");
                            if (optVal === currentVal) {
                                opt.classList.add("active");
                                if (valSpan) valSpan.textContent = opt.textContent;
                                matched = true;
                            } else {
                                opt.classList.remove("active");
                            }
                        });
                        if (!matched && options[0] && valSpan && !valSpan.textContent) {
                            options[0].classList.add("active");
                            valSpan.textContent = options[0].textContent;
                        }
                    };

                    if (hiddenSelect && !hiddenSelect.__customSelectSyncBound) {
                        hiddenSelect.__customSelectSyncBound = true;
                        hiddenSelect.addEventListener("change", syncFromSelect);
                    }
                    syncFromSelect();

                    if (trigger && !trigger.__customSelectTriggerBound) {
                        trigger.__customSelectTriggerBound = true;
                        trigger.addEventListener("click", (e) => {
                            e.stopPropagation();
                            dropdownEl.querySelectorAll(".nle-custom-select.open").forEach(other => {
                                if (other !== container) other.classList.remove("open", "open-up");
                            });

                            const triggerRect = trigger.getBoundingClientRect();
                            const dropdownRect = dropdownEl.getBoundingClientRect();

                            if (dropdownRect.bottom - triggerRect.bottom < 110) {
                                container.classList.add("open-up");
                            } else {
                                container.classList.remove("open-up");
                            }
                            container.classList.toggle("open");
                        });
                    }

                    options.forEach(opt => {
                        if (!opt.__customSelectOptBound) {
                            opt.__customSelectOptBound = true;
                            opt.addEventListener("click", (e) => {
                                e.stopPropagation();
                                const val = opt.getAttribute("data-val");
                                if (hiddenSelect) {
                                    hiddenSelect.value = val;
                                    hiddenSelect.dispatchEvent(new Event("change"));
                                }
                                options.forEach(o => o.classList.remove("active"));
                                opt.classList.add("active");
                                if (valSpan) valSpan.textContent = opt.textContent;
                                container.classList.remove("open", "open-up");
                            });
                        }
                    });
                });

                if (!dropdownEl.__customSelectPointerBound) {
                    dropdownEl.__customSelectPointerBound = true;
                    dropdownEl.addEventListener("pointerdown", (e) => {
                        if (!e.target.closest(".nle-custom-select")) {
                            dropdownEl.querySelectorAll(".nle-custom-select.open").forEach(c => c.classList.remove("open", "open-up"));
                        }
                    });
                }
            };

            this.setupDisplayCustomSelects = () => setupCustomSelects(settingsDropdown);
            this.setupDisplayCustomSelects();

            let hideTimeout = null;

            const cancelHide = () => {
                if (hideTimeout) {
                    clearTimeout(hideTimeout);
                    hideTimeout = null;
                }
            };

            const getTargetButton = () => {
                const doc = this.activeDoc || btnDisplaySettings.ownerDocument || document;
                return doc.getElementById("btn-library-display-settings") || btnDisplaySettings;
            };

            const getTargetDoc = () => {
                const btn = getTargetButton();
                return btn.ownerDocument || this.activeDoc || document;
            };

            const getTargetWin = () => {
                const doc = getTargetDoc();
                return doc.defaultView || this.activeWindow || window;
            };

            const ensureDropdownInActiveWindow = () => {
                const targetDoc = getTargetDoc();
                if (settingsDropdown.ownerDocument !== targetDoc || settingsDropdown.parentNode !== targetDoc.body) {
                    targetDoc.adoptNode(settingsDropdown);
                    targetDoc.body.appendChild(settingsDropdown);
                    setupCustomSelects(settingsDropdown);
                }
                attachWindowListeners(targetDoc, targetDoc.defaultView || window);
            };

            const positionDisplaySettings = () => {
                ensureDropdownInActiveWindow();

                const btn = getTargetButton();
                const curWin = getTargetWin();
                if (!btn || !settingsDropdown) return;

                const rect = btn.getBoundingClientRect();
                const dropdownWidth = 235;
                
                // Top: logo abaixo do botão na janela do botão
                const top = Math.round(rect.bottom + 4);
                
                // Alinha a borda direita do dropdown com a do botão
                let left = Math.round(rect.right - dropdownWidth);
                
                // Respeita os limites da viewport da janela do botão
                const winWidth = curWin.innerWidth;
                const winHeight = curWin.innerHeight;

                if (left < 10) {
                    left = 10;
                } else if (left + dropdownWidth > winWidth - 10) {
                    left = winWidth - dropdownWidth - 10;
                }
                
                // Ajusta a altura máxima para não vazar a tela
                const maxH = winHeight - top - 16;
                settingsDropdown.style.maxHeight = `${Math.max(200, maxH)}px`;
                settingsDropdown.style.left = `${left}px`;
                settingsDropdown.style.top = `${top}px`;
            };

            const showDropdown = () => {
                cancelHide();
                ensureDropdownInActiveWindow();
                settingsDropdown.querySelectorAll(".nle-custom-select.open").forEach(c => c.classList.remove("open", "open-up"));
                setupCustomSelects(settingsDropdown);
                positionDisplaySettings();
                settingsDropdown.classList.add("show");
                getTargetButton().classList.add("active");
            };

            const hideDropdown = () => {
                cancelHide();
                settingsDropdown.querySelectorAll(".nle-custom-select.open").forEach(c => c.classList.remove("open", "open-up"));
                settingsDropdown.classList.remove("show");
                getTargetButton().classList.remove("active");
            };

            const scheduleHide = (delay = 350) => {
                cancelHide();
                hideTimeout = setTimeout(() => {
                    // Não fecha se algum submenu customizado estiver aberto
                    if (settingsDropdown.querySelector(".nle-custom-select.open")) {
                        return;
                    }
                    const targetDoc = getTargetDoc();
                    if (settingsDropdown.contains(targetDoc.activeElement)) {
                        return;
                    }
                    hideDropdown();
                }, delay);
            };

            const bindButtonEvents = (btn) => {
                if (!btn || btn.__displaySettingsBound) return;
                btn.__displaySettingsBound = true;

                btn.addEventListener("click", (e) => {
                    e.stopPropagation();
                    if (settingsDropdown.classList.contains("show")) {
                        hideDropdown();
                    } else {
                        showDropdown();
                    }
                });

                btn.addEventListener("mouseenter", () => {
                    cancelHide();
                });

                btn.addEventListener("mouseleave", () => {
                    if (settingsDropdown.classList.contains("show")) {
                        scheduleHide(350);
                    }
                });
            };

            bindButtonEvents(btnDisplaySettings);

            settingsDropdown.addEventListener("mouseenter", () => {
                cancelHide();
            });

            settingsDropdown.addEventListener("mouseleave", () => {
                scheduleHide(350);
            });

            const attachWindowListeners = (doc, win) => {
                if (!doc || doc.__libDisplaySettingsBound) return;
                doc.__libDisplaySettingsBound = true;

                const btn = doc.getElementById("btn-library-display-settings");
                if (btn) bindButtonEvents(btn);

                // Clique fora infalível em fase de captura
                doc.addEventListener("pointerdown", (e) => {
                    if (settingsDropdown.classList.contains("show")) {
                        const curBtn = getTargetButton();
                        if (!settingsDropdown.contains(e.target) && !curBtn.contains(e.target) && !e.target.closest("#btn-library-display-settings")) {
                            hideDropdown();
                        }
                    }
                }, true);

                // Tecla Escape fecha imediatamente
                doc.addEventListener("keydown", (e) => {
                    if (e.key === "Escape" && settingsDropdown.classList.contains("show")) {
                        hideDropdown();
                        e.stopPropagation();
                    }
                });

                if (win) {
                    win.addEventListener("resize", () => {
                        if (settingsDropdown.classList.contains("show")) {
                            positionDisplaySettings();
                        }
                    });
                }
            };

            this.onPopoutDisplaySettings = (win) => {
                if (!win || !win.document) return;
                ensureDropdownInActiveWindow();
                attachWindowListeners(win.document, win);
                const popBtn = win.document.getElementById("btn-library-display-settings");
                if (popBtn) bindButtonEvents(popBtn);
            };

            this.onRestoreDisplaySettings = () => {
                ensureDropdownInActiveWindow();
                attachWindowListeners(document, window);
            };

            // Inicializa no documento principal
            ensureDropdownInActiveWindow();
            attachWindowListeners(document, window);

            const btnRegenTitles = document.getElementById("btn-regenerate-executive-titles");
            if (btnRegenTitles) {
                btnRegenTitles.addEventListener("click", async (e) => {
                    e.stopPropagation();
                    const ok = await (window.showConfirmPopover || showConfirmPopover)({
                        targetEl: btnRegenTitles,
                        title: "Gerar Títulos Inteligentes?",
                        message: "Deseja gerar títulos executivos inteligentes (3 a 6 palavras) para os vídeos da biblioteca via IA?",
                        confirmText: "Gerar Títulos",
                        danger: false
                    });
                    if (!ok) return;
                    btnRegenTitles.disabled = true;
                    btnRegenTitles.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> Gerando...`;
                    try {
                        const activeProjId = STATE.currentProjectId || Number(localStorage.getItem("activeProjectId")) || 2;
                        const res = await fetch(`/api/project/${activeProjId}/regenerate-titles`, { method: "POST" });
                        const data = await res.json();
                        if (window.showToast) window.showToast(data.message || "Geração de títulos iniciada!");
                        
                        // Alterna imediatamente para a aba de Tarefas na sidebar direita
                        if (window.openTasksDrawerAndSwitchTab) {
                            window.openTasksDrawerAndSwitchTab();
                        }

                        btnRegenTitles.disabled = false;
                        btnRegenTitles.innerHTML = `<i class="fa-solid fa-wand-magic-sparkles"></i> Gerar Títulos IA`;
                        hideDropdown();
                    } catch(err) {
                        alert("Erro ao disparar regeneração de títulos: " + err.message);
                        btnRegenTitles.disabled = false;
                        btnRegenTitles.innerHTML = `<i class="fa-solid fa-wand-magic-sparkles"></i> Gerar Títulos IA`;
                    }
                });
            }
        }
        
        // Custom Sort Dropdown Popover Toggling and Logic (Sistema Centralizado de Ordenação - Proposta 2)
        const SORT_CONFIG = {
            keyword: {
                defaultVal: "keyword_asc",
                invertedVal: "keyword_desc",
                states: {
                    keyword_asc: {
                        val: "keyword_asc",
                        icon: "fa-solid fa-tag",
                        dirLabel: "A-Z",
                        btnIcon: "fa-solid fa-arrow-down-a-z",
                        tooltip: "Ordenar Mídias: Palavra-Chave / Assunto (A-Z)"
                    },
                    keyword_desc: {
                        val: "keyword_desc",
                        icon: "fa-solid fa-tag",
                        dirLabel: "Z-A",
                        btnIcon: "fa-solid fa-arrow-up-a-z",
                        tooltip: "Ordenar Mídias: Palavra-Chave / Assunto (Z-A)"
                    }
                }
            },
            title: {
                defaultVal: "title_asc",
                invertedVal: "title_desc",
                states: {
                    title_asc: {
                        val: "title_asc",
                        icon: "fa-solid fa-font",
                        dirLabel: "A-Z",
                        btnIcon: "fa-solid fa-arrow-down-a-z",
                        tooltip: "Ordenar Mídias: Título & Pessoas (A-Z)"
                    },
                    title_desc: {
                        val: "title_desc",
                        icon: "fa-solid fa-font",
                        dirLabel: "Z-A",
                        btnIcon: "fa-solid fa-arrow-up-a-z",
                        tooltip: "Ordenar Mídias: Título & Pessoas (Z-A)"
                    }
                }
            },
            filename: {
                defaultVal: "filename_asc",
                invertedVal: "filename_desc",
                states: {
                    filename_asc: {
                        val: "filename_asc",
                        icon: "fa-solid fa-file-lines",
                        dirLabel: "A-Z",
                        btnIcon: "fa-solid fa-arrow-down-a-z",
                        tooltip: "Ordenar Mídias: Nome do Arquivo (A-Z)"
                    },
                    filename_desc: {
                        val: "filename_desc",
                        icon: "fa-solid fa-file-lines",
                        dirLabel: "Z-A",
                        btnIcon: "fa-solid fa-arrow-up-a-z",
                        tooltip: "Ordenar Mídias: Nome do Arquivo (Z-A)"
                    }
                }
            },
            duration: {
                defaultVal: "duration_asc",
                invertedVal: "duration_desc",
                states: {
                    duration_asc: {
                        val: "duration_asc",
                        icon: "fa-solid fa-clock",
                        dirLabel: "Curto ➔ Longo",
                        btnIcon: "fa-solid fa-arrow-down-short-wide",
                        tooltip: "Ordenar Mídias: Duração (Mais rápido primeiro)"
                    },
                    duration_desc: {
                        val: "duration_desc",
                        icon: "fa-solid fa-clock",
                        dirLabel: "Longo ➔ Curto",
                        btnIcon: "fa-solid fa-arrow-down-wide-short",
                        tooltip: "Ordenar Mídias: Duração (Mais longo primeiro)"
                    }
                }
            },
            date: {
                defaultVal: "date_desc",
                invertedVal: "date_asc",
                states: {
                    date_desc: {
                        val: "date_desc",
                        icon: "fa-solid fa-calendar-days",
                        dirLabel: "Recente",
                        btnIcon: "fa-solid fa-calendar-days",
                        tooltip: "Ordenar Mídias: Data (Mais recente primeiro)"
                    },
                    date_asc: {
                        val: "date_asc",
                        icon: "fa-solid fa-calendar-days",
                        dirLabel: "Antiga",
                        btnIcon: "fa-solid fa-calendar-day",
                        tooltip: "Ordenar Mídias: Data (Mais antiga primeiro)"
                    }
                }
            },
            type: {
                defaultVal: "type_interview",
                invertedVal: "type_broll",
                states: {
                    type_interview: {
                        val: "type_interview",
                        icon: "fa-solid fa-layer-group",
                        dirLabel: "Entrevistas 1º",
                        btnIcon: "fa-solid fa-microphone",
                        tooltip: "Ordenar Mídias: Entrevistas primeiro"
                    },
                    type_broll: {
                        val: "type_broll",
                        icon: "fa-solid fa-layer-group",
                        dirLabel: "B-Rolls 1º",
                        btnIcon: "fa-solid fa-video",
                        tooltip: "Ordenar Mídias: B-Rolls primeiro"
                    }
                }
            }
        };

        const getSortKeyFromVal = (val) => {
            if (!val) return "keyword";
            if (val.startsWith("keyword_")) return "keyword";
            if (val.startsWith("title_")) return "keyword";
            if (val.startsWith("filename_") || val.startsWith("name_")) return "filename";
            if (val.startsWith("duration_")) return "duration";
            if (val.startsWith("date_")) return "date";
            if (val.startsWith("type_")) return "type";
            return "keyword";
        };

        const getSortStateInfo = (sortVal) => {
            let actualVal = sortVal;
            if (actualVal === "name_asc") actualVal = "filename_asc";
            else if (actualVal === "name_desc") actualVal = "filename_desc";
            const key = getSortKeyFromVal(actualVal);
            const cfg = SORT_CONFIG[key] || SORT_CONFIG.keyword || SORT_CONFIG.title;
            return cfg.states[actualVal] || cfg.states[cfg.defaultVal];
        };

        const syncSortUI = (currentSortVal) => {
            const activeKey = getSortKeyFromVal(currentSortVal);
            const stateInfo = getSortStateInfo(currentSortVal);

            getAllLibraryDocuments().forEach(doc => {
                // 1. Atualiza o botão principal na barra
                const btnSort = doc.getElementById("btn-library-sort");
                if (btnSort) {
                    btnSort.innerHTML = `<i class="${stateInfo.btnIcon}"></i>`;
                    btnSort.setAttribute("data-tooltip", stateInfo.tooltip);
                    btnSort.removeAttribute("title");
                }

                // 2. Atualiza o select oculto se existir
                const sortSelect = doc.getElementById("library-sort-by");
                if (sortSelect && sortSelect.value !== currentSortVal) {
                    sortSelect.value = currentSortVal;
                }

                // 3. Atualiza as opções do dropdown
                const dropdown = doc.getElementById("library-sort-dropdown");
                if (dropdown) {
                    dropdown.querySelectorAll(".sort-option").forEach(opt => {
                        const sortKey = opt.getAttribute("data-sort-key");
                        const cfg = SORT_CONFIG[sortKey];
                        if (!cfg) return;

                        const isThisActive = sortKey === activeKey;
                        opt.classList.toggle("active", isThisActive);

                        const optVal = isThisActive ? currentSortVal : cfg.defaultVal;
                        const optState = cfg.states[optVal] || cfg.states[cfg.defaultVal];

                        const dirEl = opt.querySelector(".sort-opt-dir");
                        if (dirEl) {
                            dirEl.textContent = optState.dirLabel;
                        }

                        const iconEl = opt.querySelector(".sort-opt-left i");
                        if (iconEl && optState.icon) {
                            iconEl.className = optState.icon;
                        }
                    });
                }
            });
        };

        const applySort = (newSortVal) => {
            localStorage.setItem("library_sort_by", newSortVal);
            syncSortUI(newSortVal);
            if (window.libraryInstance) {
                window.libraryInstance.scheduleRenderMedia({ preserveScroll: true });
            }
            if (window.libraryScrollIndex && typeof window.libraryScrollIndex.requestRibbonRedraw === "function") {
                window.libraryScrollIndex.requestRibbonRedraw();
            }
        };
        this.applySort = applySort;
        this.syncSortUI = syncSortUI;

        const btnSortMain = document.getElementById("btn-library-sort");
        const sortDropdown = document.getElementById("library-sort-dropdown");

        if (btnSortMain && sortDropdown) {
            let hideTimeout = null;

            const cancelHide = () => {
                if (hideTimeout) {
                    clearTimeout(hideTimeout);
                    hideTimeout = null;
                }
            };

            const scheduleHide = (delay = 280) => {
                cancelHide();
                hideTimeout = setTimeout(() => {
                    const targetDoc = getTargetDoc();
                    if (sortDropdown.contains(targetDoc.activeElement)) {
                        return;
                    }
                    hideDropdown();
                }, delay);
            };

            const hideAllTooltips = () => {
                getAllLibraryDocuments().forEach(d => {
                    const tip = d.getElementById("global-tooltip");
                    if (tip) {
                        tip.classList.remove("visible");
                        tip.classList.remove("media-desc-tooltip");
                        tip.style.width = "";
                        tip.style.maxWidth = "";
                    }
                    const scrollTip = d.getElementById("library-scroll-index-tooltip");
                    if (scrollTip) {
                        scrollTip.style.display = "none";
                        scrollTip.classList.remove("visible");
                    }
                });
                if (typeof window.hideGlobalTooltip === "function") {
                    window.hideGlobalTooltip();
                }
            };

            const getTargetButton = () => {
                const targetDoc = (this.activeDoc && !this.activeDoc.defaultView?.closed)
                    ? this.activeDoc
                    : ((window.popoutWindows?.["sidebar-left"]?.document && !window.popoutWindows["sidebar-left"].closed)
                        ? window.popoutWindows["sidebar-left"].document
                        : (btnSortMain ? btnSortMain.ownerDocument : document));
                return targetDoc.getElementById("btn-library-sort") || btnSortMain;
            };

            const getTargetDoc = () => {
                const btn = getTargetButton();
                return btn ? (btn.ownerDocument || this.activeDoc || document) : (this.activeDoc || document);
            };

            const getTargetWin = () => {
                const doc = getTargetDoc();
                return doc.defaultView || this.activeWindow || window;
            };

            const ensureDropdownInActiveWindow = () => {
                const targetDoc = getTargetDoc();
                if (!targetDoc || !targetDoc.body || !sortDropdown) return;
                if (sortDropdown.ownerDocument !== targetDoc || sortDropdown.parentNode !== targetDoc.body) {
                    try {
                        targetDoc.adoptNode(sortDropdown);
                        targetDoc.body.appendChild(sortDropdown);
                    } catch (err) {
                        console.warn("[LibrarySort] Erro ao adotar nó do dropdown:", err);
                    }
                }
                attachWindowListeners(targetDoc, targetDoc.defaultView || window);
            };

            const positionSortDropdown = () => {
                ensureDropdownInActiveWindow();
                const btn = getTargetButton();
                const curWin = getTargetWin();
                if (!btn || !sortDropdown) return;

                const rect = btn.getBoundingClientRect();
                const dropdownWidth = 185;
                const top = Math.round(rect.bottom + 4);
                let left = Math.round(rect.right - dropdownWidth);
                const winWidth = curWin.innerWidth;
                const winHeight = curWin.innerHeight;

                if (left < 10) left = 10;
                else if (left + dropdownWidth > winWidth - 10) left = winWidth - dropdownWidth - 10;

                const maxH = winHeight - top - 16;
                sortDropdown.style.maxHeight = `${Math.max(150, maxH)}px`;
                sortDropdown.style.top = `${top}px`;
                sortDropdown.style.left = `${left}px`;
                sortDropdown.style.right = "auto";
            };

            const showDropdown = () => {
                cancelHide();
                hideAllTooltips();
                ensureDropdownInActiveWindow();
                positionSortDropdown();
                sortDropdown.style.display = "flex";
                sortDropdown.classList.add("show");
                const btn = getTargetButton();
                if (btn) btn.classList.add("active");
            };

            const hideDropdown = () => {
                cancelHide();
                sortDropdown.style.display = "none";
                sortDropdown.classList.remove("show");
                const btn = getTargetButton();
                if (btn) btn.classList.remove("active");
            };

            const toggleSortDropdown = (forceShow) => {
                const isCurrentlyHidden = sortDropdown.style.display === "none" || !sortDropdown.classList.contains("show");
                const shouldShow = forceShow !== undefined ? forceShow : isCurrentlyHidden;
                if (shouldShow) {
                    showDropdown();
                } else {
                    hideDropdown();
                }
            };

            const bindButtonEvents = (btn) => {
                if (!btn || btn.__librarySortBound) return;
                btn.__librarySortBound = true;

                btn.addEventListener("click", (e) => {
                    e.stopPropagation();
                    hideAllTooltips();
                    toggleSortDropdown();
                });

                btn.addEventListener("mouseenter", () => {
                    cancelHide();
                });

                btn.addEventListener("mouseleave", () => {
                    if (sortDropdown.classList.contains("show")) {
                        scheduleHide(280);
                    }
                });

                // Clique com botão direito ou Alt+Clique inverte a direção atual diretamente
                btn.addEventListener("contextmenu", (e) => {
                    e.preventDefault();
                    hideAllTooltips();
                    const currentVal = localStorage.getItem("library_sort_by") || "keyword_asc";
                    const key = getSortKeyFromVal(currentVal);
                    const cfg = SORT_CONFIG[key];
                    if (cfg) {
                        const nextVal = (currentVal === cfg.defaultVal) ? cfg.invertedVal : cfg.defaultVal;
                        applySort(nextVal);
                    }
                });
            };

            // Eventos de hover no próprio box de ordenação
            sortDropdown.addEventListener("mouseenter", () => {
                cancelHide();
            });

            sortDropdown.addEventListener("mouseleave", () => {
                scheduleHide(280);
            });

            // Clique nas opções do dropdown (vinculado uma única vez ao elemento do dropdown)
            sortDropdown.querySelectorAll(".sort-option").forEach(opt => {
                opt.addEventListener("click", (e) => {
                    e.stopPropagation();
                    cancelHide(); // Mantém o hover ativo e impede fechamento acidental
                    hideAllTooltips();
                    const sortKey = opt.getAttribute("data-sort-key");
                    const cfg = SORT_CONFIG[sortKey];
                    if (!cfg) return;

                    const currentVal = localStorage.getItem("library_sort_by") || "keyword_asc";
                    const activeKey = getSortKeyFromVal(currentVal);

                    let newVal;
                    if (sortKey === activeKey) {
                        // Inverte a direção do critério ativo (toggle)
                        newVal = (currentVal === cfg.defaultVal) ? cfg.invertedVal : cfg.defaultVal;
                    } else {
                        // Ativa novo critério na direção padrão
                        newVal = cfg.defaultVal;
                    }

                    applySort(newVal);
                    // O box se mantém aberto quando clicamos em uma opção dele mas mantemos o hover!
                });
            });

            const attachWindowListeners = (doc, win) => {
                if (!doc || doc.__librarySortWindowBound) return;
                doc.__librarySortWindowBound = true;

                const btn = doc.getElementById("btn-library-sort");
                if (btn) bindButtonEvents(btn);

                // Clique fora infalível em fase de captura
                doc.addEventListener("pointerdown", (e) => {
                    if (sortDropdown.classList.contains("show")) {
                        const curBtn = getTargetButton();
                        if (!sortDropdown.contains(e.target) && !curBtn?.contains(e.target) && !e.target.closest("#btn-library-sort")) {
                            hideDropdown();
                        }
                    }
                }, true);

                // Tecla Escape fecha o dropdown
                doc.addEventListener("keydown", (e) => {
                    if (e.key === "Escape" && sortDropdown.classList.contains("show")) {
                        hideDropdown();
                        e.stopPropagation();
                    }
                });

                if (win) {
                    win.addEventListener("resize", () => {
                        if (sortDropdown.classList.contains("show")) {
                            positionSortDropdown();
                        }
                    });
                }
            };

            this.onPopoutLibrarySort = (win) => {
                if (!win || !win.document) return;
                ensureDropdownInActiveWindow();
                attachWindowListeners(win.document, win);
                const popBtn = win.document.getElementById("btn-library-sort");
                if (popBtn) bindButtonEvents(popBtn);
                const currentVal = localStorage.getItem("library_sort_by") || "keyword_asc";
                syncSortUI(currentVal);
            };

            this.onRestoreLibrarySort = () => {
                ensureDropdownInActiveWindow();
                attachWindowListeners(document, window);
                const currentVal = localStorage.getItem("library_sort_by") || "keyword_asc";
                syncSortUI(currentVal);
            };

            // Inicializa no documento principal
            ensureDropdownInActiveWindow();
            attachWindowListeners(document, window);
            if (btnSortMain) bindButtonEvents(btnSortMain);
        }

        const initialSort = localStorage.getItem("library_sort_by") || "keyword_asc";
        syncSortUI(initialSort);
        
        // Status Cycle Button and Synchronization
        const btnStatusCycle = document.getElementById("btn-status-filter-cycle");
        const statusSelect = document.getElementById("library-filter-status");
        if (btnStatusCycle && statusSelect) {
            const statuses = [
                { val: "all", icon: "fa-solid fa-filter", label: "Status: Todos", color: "var(--text-secondary)" },
                { val: "pending", icon: "fa-solid fa-hourglass-half", label: "Status: Não Analisados", color: "var(--color-cyan)" },
                { val: "processed", icon: "fa-solid fa-circle-check", label: "Status: Analisados (IA)", color: "var(--color-emerald)" },
                { val: "error", icon: "fa-solid fa-circle-exclamation", label: "Status: Com Falhas", color: "var(--color-rose)" }
            ];
            
            let currentIndex = statuses.findIndex(s => s.val === statusSelect.value);
            if (currentIndex === -1) currentIndex = 0;
            
            const updateStatusUI = (index) => {
                const state = statuses[index];
                btnStatusCycle.innerHTML = `<i class="${state.icon}"></i>`;
                btnStatusCycle.style.color = state.color;
                btnStatusCycle.setAttribute("title", state.label);
                btnStatusCycle.setAttribute("data-tooltip", state.label);
            };
            
            updateStatusUI(currentIndex);
            
            btnStatusCycle.addEventListener("click", () => {
                currentIndex = (currentIndex + 1) % statuses.length;
                const nextState = statuses[currentIndex];
                statusSelect.value = nextState.val;
                statusSelect.dispatchEvent(new Event("change"));
                updateStatusUI(currentIndex);
            });

            // Store references on instance for query sync
            this._btnStatusCycle = btnStatusCycle;
            this._statusSelect = statusSelect;
            this._statuses = statuses;
            this._updateStatusUI = updateStatusUI;
            this._setCurrentIndex = (val) => {
                const idx = statuses.findIndex(s => s.val === val);
                if (idx !== -1) currentIndex = idx;
            };
        }
        
        // Checkboxes de exibição
        const chkThumbnails = document.getElementById("chk-show-thumbnails");
        const chkDuration = document.getElementById("chk-show-duration");
        const chkTags = document.getElementById("chk-show-tags");
        const chkStatus = document.getElementById("chk-show-status");
        
        function applyDisplayClasses() {
            const doc = (window.popoutWindows?.["sidebar-left"]?.document && !window.popoutWindows["sidebar-left"].closed)
                ? window.popoutWindows["sidebar-left"].document
                : (window.libraryInstance?.activeDoc || document);
            const chkThumb = doc.getElementById("chk-show-thumbnails") || document.getElementById("chk-show-thumbnails");
            const chkDur = doc.getElementById("chk-show-duration") || document.getElementById("chk-show-duration");
            const chkTag = doc.getElementById("chk-show-tags") || document.getElementById("chk-show-tags");
            const chkStat = doc.getElementById("chk-show-status") || document.getElementById("chk-show-status");

            const lists = getAllMediaLists();
            lists.forEach(list => {
                list.classList.toggle("hide-thumbnails", chkThumb ? !chkThumb.checked : false);
                list.classList.toggle("hide-duration", chkDur ? !chkDur.checked : false);
                list.classList.toggle("hide-tags", chkTag ? !chkTag.checked : false);
                list.classList.toggle("hide-status", chkStat ? !chkStat.checked : false);
            });
        }
        
        const checkboxes = [chkThumbnails, chkDuration, chkTags, chkStatus];
        checkboxes.forEach(chk => {
            if (chk) {
                // Carregar estado salvo
                const savedVal = localStorage.getItem(`lib-pref-${chk.id}`);
                if (savedVal !== null) {
                    chk.checked = savedVal === "true";
                }
                
                chk.addEventListener("change", () => {
                    localStorage.setItem(`lib-pref-${chk.id}`, chk.checked);
                    applyDisplayClasses();
                    if (window.libraryInstance) window.libraryInstance.scheduleRenderMedia();
                });
            }
        });

        // Checkboxes de metadados no Tooltip de Decupagem
        const chkTooltipCat = document.getElementById("chk-tooltip-category");
        const chkTooltipSpk = document.getElementById("chk-tooltip-speaker");
        const chkTooltipDur = document.getElementById("chk-tooltip-duration");
        const chkTooltipTags = document.getElementById("chk-tooltip-tags");
        
        const tooltipPrefsList = [
            { el: chkTooltipCat, key: "category" },
            { el: chkTooltipSpk, key: "speaker" },
            { el: chkTooltipDur, key: "duration" },
            { el: chkTooltipTags, key: "tags" }
        ];

        tooltipPrefsList.forEach(({ el, key }) => {
            if (el) {
                if (window.tooltipDisplayPreferences && window.tooltipDisplayPreferences[key] !== undefined) {
                    el.checked = !!window.tooltipDisplayPreferences[key];
                } else {
                    el.checked = false;
                }
                el.addEventListener("change", () => {
                    if (!window.tooltipDisplayPreferences) window.tooltipDisplayPreferences = {};
                    window.tooltipDisplayPreferences[key] = el.checked;
                    localStorage.setItem("tooltipDisplayPreferences", JSON.stringify(window.tooltipDisplayPreferences));
                    if (window.libraryInstance) window.libraryInstance.scheduleRenderMedia();
                });
            }
        });
        
        applyDisplayClasses();

        // Modo de Visualização (Galeria Clean vs Cenas Cromáticas vs Grade de Cards vs Lista)
        const btnViewModeGallery = document.getElementById("btn-view-mode-gallery");
        const btnViewModeScenes = document.getElementById("btn-view-mode-scenes");
        const btnViewModeGrid = document.getElementById("btn-view-mode-grid");
        const btnViewModeList = document.getElementById("btn-view-mode-list");
        
        // Com a galeria agrupada ativa, clicar de novo no botão abre o menu de agrupamento.
        function updateScenesButtonTooltip(btnScn) {
            const title = btnScn.dataset.groupingTitle || "Agrupamento";
            const tip = btnScn.classList.contains("active") ? `${title} — clique para trocar o agrupamento` : title;
            btnScn.title = tip;
            btnScn.setAttribute("data-tooltip", tip);
        }

        function syncActiveGroupingUI(groupingKey) {
            const GROUP_CONFIG = {
                "color_scenes": { icon: "fa-palette", color: "#06b6d4", title: "Cenas por Cor (Decupagem Cromática)", label: "Cenas" },
                "color_palette_global": { icon: "fa-droplet", color: "#ec4899", title: "Paletas Globais de Cor", label: "Paletas" },
                "shot_scale": { icon: "fa-expand", color: "#f59e0b", title: "Escala de Plano (Closes, Gerais)", label: "Escalas" },
                "speakers": { icon: "fa-microphone-lines", color: "#8b5cf6", title: "Pessoas & Falantes", label: "Falantes" },
                "date": { icon: "fa-calendar-days", color: "#10b981", title: "Diárias / Datas", label: "Datas" },
                "smart_bins": { icon: "fa-wand-magic-sparkles", color: "#c084fc", title: "Smart Bins & Temas", label: "Smart Bins" },
                "keyword": { icon: "fa-tags", color: "#38bdf8", title: "Palavras-Chave & Assuntos", label: "Assuntos" },
                "folder": { icon: "fa-folder", color: "#a855f7", title: "Pastas / Bins", label: "Pastas" },
                "none": { icon: "fa-grip", color: "#94a3b8", title: "Sem Agrupamento (Contínuo)", label: "Contínuo" }
            };
            const conf = GROUP_CONFIG[groupingKey] || GROUP_CONFIG["color_scenes"];

            getAllLibraryDocuments().forEach(doc => {
                const btnScn = doc.getElementById("btn-view-mode-scenes");
                if (btnScn) {
                    btnScn.dataset.groupingTitle = conf.title;
                    updateScenesButtonTooltip(btnScn);
                    btnScn.innerHTML = `<i class="fa-solid ${conf.icon}" style="color: ${conf.color};"></i>`;
                }
                const modeIcon = doc.getElementById("decoupage-mode-icon");
                const modeText = doc.getElementById("decoupage-mode-text");
                if (modeIcon) {
                    modeIcon.className = `fa-solid ${conf.icon}`;
                    modeIcon.style.color = conf.color;
                }
                if (modeText) {
                    modeText.textContent = conf.label;
                }
                const dropdown = doc.getElementById("decoupage-mode-dropdown");
                if (dropdown) {
                    dropdown.querySelectorAll(".decoupage-mode-option").forEach(opt => {
                        opt.classList.toggle("active", opt.dataset.grouping === groupingKey);
                    });
                }
                const sel = doc.getElementById("sel-gallery-grouping");
                if (sel && sel.value !== groupingKey) {
                    sel.value = groupingKey;
                }
            });
        }
        window.syncActiveGroupingUI = syncActiveGroupingUI;

        function setViewMode(mode) {
            let validMode = (mode === "grid" || mode === "list") ? mode : "gallery";
            let isScenes = (mode === "scenes");
            let curGroup = localStorage.getItem("gallery-pref-grouping") || "date";
            
            if (isScenes) {
                validMode = "gallery";
                if (curGroup === "none") {
                    curGroup = "color_scenes";
                    localStorage.setItem("gallery-pref-grouping", curGroup);
                }
                syncActiveGroupingUI(curGroup);
            } else if (mode === "gallery") {
                if (curGroup && curGroup !== "none") {
                    isScenes = true;
                }
                syncActiveGroupingUI(curGroup);
            }

            const lists = getAllMediaLists();
            lists.forEach(list => {
                list.classList.remove("view-mode-grid", "view-mode-gallery");
                if (validMode === "grid") list.classList.add("view-mode-grid");
                else if (validMode === "gallery") list.classList.add("view-mode-gallery");
            });

            getAllLibraryDocuments().forEach(doc => {
                try {
                    const btnGal = doc.getElementById("btn-view-mode-gallery");
                    const btnScn = doc.getElementById("btn-view-mode-scenes");
                    const btnGrd = doc.getElementById("btn-view-mode-grid");
                    const btnLst = doc.getElementById("btn-view-mode-list");
                    [btnGal, btnScn, btnGrd, btnLst].forEach(b => b?.classList.remove("active"));
                    if (validMode === "gallery") {
                        if (isScenes) {
                            btnScn?.classList.add("active");
                        } else {
                            btnGal?.classList.add("active");
                        }
                    } else if (validMode === "grid") {
                        btnGrd?.classList.add("active");
                    } else if (validMode === "list") {
                        btnLst?.classList.add("active");
                    }
                    if (btnScn) updateScenesButtonTooltip(btnScn);
                } catch (e) {}
            });

            localStorage.setItem("lib-pref-view-mode", validMode);
            if (window.libraryInstance) {
                window.libraryInstance.scheduleRenderMedia({ preserveScroll: true });
            }
            if (window.libraryScrollIndex && typeof window.libraryScrollIndex.requestRibbonRedraw === "function") {
                window.libraryScrollIndex.requestRibbonRedraw();
            }
        }
        window._setViewMode = setViewMode;
        
        if (btnViewModeGallery) {
            btnViewModeGallery.addEventListener("click", () => {
                localStorage.setItem("gallery-pref-grouping", "date");
                syncActiveGroupingUI("date");
                setViewMode("gallery");
            });
        }
        // Menu de agrupamento preso ao botão: mesmas opções do menu da régua de decupagem
        // (copiadas dele), para trocar o agrupamento mesmo com a régua recolhida.
        function toggleGroupingMenu(btn) {
            const doc = btn.ownerDocument || document;
            const win = doc.defaultView || window;
            let menu = doc.getElementById("grouping-toolbar-menu");
            if (!menu) {
                const source = doc.getElementById("decoupage-mode-dropdown") || document.getElementById("decoupage-mode-dropdown");
                if (!source) return;
                menu = doc.createElement("div");
                menu.id = "grouping-toolbar-menu";
                menu.className = "decoupage-mode-dropdown-menu glassmorphism";
                menu.innerHTML = source.innerHTML;
                menu.querySelectorAll(".decoupage-mode-option").forEach(opt => {
                    opt.addEventListener("click", (e) => {
                        e.stopPropagation();
                        menu.classList.remove("show");
                        window.libraryInstance?.applyGroupingMode(opt.dataset.grouping);
                    });
                });
                doc.body.appendChild(menu);
                doc.addEventListener("click", (e) => {
                    if (!menu.contains(e.target) && !e.target.closest?.("#btn-view-mode-scenes")) menu.classList.remove("show");
                });
                // Captura na janela: outros atalhos de Esc no document param a propagação antes
                win.addEventListener("keydown", (e) => {
                    if (e.key === "Escape") menu.classList.remove("show");
                }, true);
            }
            if (menu.classList.contains("show")) {
                menu.classList.remove("show");
                return;
            }
            const current = localStorage.getItem("gallery-pref-grouping") || "date";
            menu.querySelectorAll(".decoupage-mode-option").forEach(opt => {
                opt.classList.toggle("active", opt.dataset.grouping === current);
            });
            const r = btn.getBoundingClientRect();
            menu.classList.add("show");
            const left = Math.min(r.left, win.innerWidth - menu.offsetWidth - 8);
            menu.style.left = `${Math.max(8, Math.round(left))}px`;
            menu.style.top = `${Math.round(r.bottom + 4)}px`;
        }

        if (btnViewModeScenes) {
            btnViewModeScenes.addEventListener("click", () => {
                if (btnViewModeScenes.classList.contains("active")) {
                    toggleGroupingMenu(btnViewModeScenes);
                    return;
                }
                let curGroup = localStorage.getItem("gallery-pref-grouping") || "color_scenes";
                if (curGroup === "none") {
                    curGroup = "color_scenes";
                    localStorage.setItem("gallery-pref-grouping", curGroup);
                }
                syncActiveGroupingUI(curGroup);
                setViewMode("scenes");
            });
        }
        if (btnViewModeGrid) {
            btnViewModeGrid.addEventListener("click", () => setViewMode("grid"));
        }
        if (btnViewModeList) {
            btnViewModeList.addEventListener("click", () => setViewMode("list"));
        }

        // Configurações do Modo Galeria Clean
        const selGrouping = document.getElementById("sel-gallery-grouping");
        if (selGrouping) {
            const initialGroup = localStorage.getItem("gallery-pref-grouping") || "date";
            selGrouping.value = initialGroup;
            syncActiveGroupingUI(initialGroup);
            selGrouping.addEventListener("change", (e) => {
                const newVal = e.target.value;
                localStorage.setItem("gallery-pref-grouping", newVal);
                syncActiveGroupingUI(newVal);
                getAllLibraryDocuments().forEach(doc => {
                    const otherSel = doc.getElementById("sel-gallery-grouping");
                    if (otherSel && otherSel !== e.target) otherSel.value = newVal;
                });
                if (window.libraryInstance) {
                    window.libraryInstance.clearDecoupageFilter();
                    window.libraryInstance.scheduleRenderMedia({ preserveScroll: false });
                }
            });
        }

        const chkShowKeyword = document.getElementById("chk-gallery-show-keyword");
        if (chkShowKeyword) {
            chkShowKeyword.checked = localStorage.getItem("gallery-pref-show-keyword") === "true";
            chkShowKeyword.addEventListener("change", (e) => {
                localStorage.setItem("gallery-pref-show-keyword", e.target.checked ? "true" : "false");
                if (window.libraryInstance) window.libraryInstance.scheduleRenderMedia({ preserveScroll: true });
            });
        }

        const gapSlider = document.getElementById("gallery-gap-slider");
        const gapVal = document.getElementById("gallery-gap-val");
        if (gapSlider) {
            const savedGap = localStorage.getItem("gallery-pref-gap") || "2";
            gapSlider.value = savedGap;
            if (gapVal) gapVal.textContent = `${savedGap}px`;
            
            const updateGap = (val) => {
                const px = `${val}px`;
                if (gapVal) gapVal.textContent = px;
                localStorage.setItem("gallery-pref-gap", val);
                const lists = getAllMediaLists();
                lists.forEach(l => l.style.setProperty("--gallery-gap", px));
            };

            gapSlider.addEventListener("input", (e) => updateGap(e.target.value));
        }

        const selHoverDur = document.getElementById("sel-gallery-hover-duration");
        if (selHoverDur) {
            selHoverDur.value = localStorage.getItem("gallery-pref-hover-duration") || "3.5";
            selHoverDur.addEventListener("change", (e) => {
                localStorage.setItem("gallery-pref-hover-duration", e.target.value);
            });
        }

        const selAltInterval = document.getElementById("sel-gallery-alt-interval");
        if (selAltInterval) {
            selAltInterval.value = localStorage.getItem("gallery-pref-alt-interval") || "500";
            selAltInterval.addEventListener("change", (e) => {
                localStorage.setItem("gallery-pref-alt-interval", e.target.value);
            });
        }

        // Checkboxes do HUD Shift + Hover
        [
            { id: "chk-hud-title", key: "gallery-hud-title" },
            { id: "chk-hud-keyword", key: "gallery-hud-keyword" },
            { id: "chk-hud-filename", key: "gallery-hud-filename" },
            { id: "chk-hud-summary", key: "gallery-hud-summary" },
            { id: "chk-hud-speaker", key: "gallery-hud-speaker" },
            { id: "chk-hud-tags", key: "gallery-hud-tags" },
            { id: "chk-hud-tech", key: "gallery-hud-tech" }
        ].forEach(item => {
            const el = document.getElementById(item.id);
            if (el) {
                el.checked = localStorage.getItem(item.key) !== "false";
                el.addEventListener("change", () => {
                    localStorage.setItem(item.key, el.checked ? "true" : "false");
                });
            }
        });
        
        // Zoom Slider
        const zoomSlider = document.getElementById("library-zoom-slider");
        const zoomLabel = document.getElementById("library-zoom-label");
        
        function setZoomValue(val) {
            const numericVal = Math.max(30, Math.min(300, parseInt(val, 10)));
            if (isNaN(numericVal)) return;

            const lists = getAllMediaLists();
            lists.forEach(list => {
                list.style.setProperty("--thumb-width", `${numericVal}px`);
                list.style.setProperty("--thumb-height", `${Math.round(numericVal * 9 / 16)}px`);
                list.style.setProperty("--gallery-item-height", `${Math.max(60, Math.min(300, numericVal))}px`);
                updateZoomTier(list, numericVal);
            });

            getAllLibraryDocuments().forEach(doc => {
                try {
                    const lbl = doc.getElementById("library-zoom-label");
                    if (lbl) lbl.textContent = `${numericVal}px`;
                    const sld = doc.getElementById("library-zoom-slider");
                    if (sld) {
                        sld.value = numericVal;
                        sld.setAttribute("data-tooltip", `Zoom Thumbs: ${numericVal}px`);
                    }
                } catch (e) {}
            });

            localStorage.setItem("lib-pref-zoom", numericVal);
        }
        
        if (zoomSlider) {
            zoomSlider.addEventListener("input", (e) => {
                setZoomValue(parseInt(e.target.value));
            });
            zoomSlider.addEventListener("dblclick", () => {
                setZoomValue(110);
            });
        }

        this.applyDisplayClasses = applyDisplayClasses;
        this.setViewMode = setViewMode;
        this.setZoomValue = setZoomValue;
        this.getAllMediaLists = getAllMediaLists;
        window.setLibraryZoomValue = setZoomValue;
        window.getAllMediaLists = getAllMediaLists;
        
        // Carrega preferências salvas (Galeria Clean como NOVO PADRÃO)
        const savedViewMode = localStorage.getItem("lib-pref-view-mode") || "gallery";
        setViewMode(savedViewMode);
        
        const savedZoom = localStorage.getItem("lib-pref-zoom") || "110";
        setZoomValue(parseInt(savedZoom));

        // Alternância da Régua de Decupagem (Mostrar / Ocultar)
        const syncDecoupageStripVisibility = (visible) => {
            getAllLibraryDocuments().forEach(d => {
                const strip = d.getElementById("library-decoupage-strip");
                const btn = d.getElementById("btn-toggle-decoupage-strip");
                if (btn) btn.classList.toggle("active", visible);
                if (strip && !visible) {
                    strip.style.display = "none";
                }
            });
        };

        const isDecoupageStripPrefVisible = localStorage.getItem("library-decoupage-strip-visible") !== "false";
        syncDecoupageStripVisibility(isDecoupageStripPrefVisible);

        getAllLibraryDocuments().forEach(doc => {
            const btnToggleStrip = doc.getElementById("btn-toggle-decoupage-strip");
            if (btnToggleStrip && !btnToggleStrip._hasBoundClick) {
                btnToggleStrip._hasBoundClick = true;
                btnToggleStrip.addEventListener("click", () => {
                    const cur = localStorage.getItem("library-decoupage-strip-visible") !== "false";
                    const next = !cur;
                    localStorage.setItem("library-decoupage-strip-visible", String(next));
                    syncDecoupageStripVisibility(next);
                    if (next && window.libraryInstance) {
                        window.libraryInstance.scheduleRenderMedia({ preserveScroll: true });
                    }
                });
            }
        });

        // Busca de mídias (Filtro em tempo real)
        const searchInput = document.getElementById("library-search-input");
        if (searchInput) {
            this._lastSearchQuery = searchInput.value;
            searchInput.addEventListener("input", () => {
                const query = searchInput.value;
                const isNewQuery = this._lastSearchQuery !== undefined && this._lastSearchQuery !== query;
                this._lastSearchQuery = query;

                if (isNewQuery) {
                    // Quando o usuário digita uma busca explicitamente nova, reseta para o topo dos resultados
                    this.saveTabScrollPosition("tab-media", 0);
                    this.saveTabScrollPosition("tab-docs", 0);
                }

                // Sincroniza o botão cíclico de status se o texto de busca for alterado
                if (this._btnStatusCycle && this._statusSelect) {
                    let detectedVal = "all";
                    if (/\bstatus:pendente\b/.test(query)) {
                        detectedVal = "pending";
                    } else if (/\(status:(asr|visao)\b/.test(query) || /\bstatus:(asr|visao)\b/.test(query)) {
                        detectedVal = "processed";
                    } else if (/\bstatus:erro\b/.test(query)) {
                        detectedVal = "error";
                    }
                    
                    if (this._statusSelect.value !== detectedVal) {
                        this._statusSelect.value = detectedVal;
                        this._setCurrentIndex(detectedVal);
                        const idx = this._statuses.findIndex(s => s.val === detectedVal);
                        if (idx !== -1) {
                            this._updateStatusUI(idx);
                        }
                    }
                }

                // Redesenhar a arvore inteira custa centenas de ms com uma
                // biblioteca grande; sem debounce cada tecla travava a digitacao.
                if (this._searchRenderTimer) clearTimeout(this._searchRenderTimer);
                this._searchRenderTimer = setTimeout(() => {
                    this._searchRenderTimer = null;

                    // 1. Aba de Mídias (vídeos + fotos, render unico coalescido)
                    this.scheduleRenderMedia();

                    // 2. Aba de Documentos
                    if (this.allDocuments) {
                        this.renderDocuments(this.allDocuments);
                    }

                    // 3. Aba de Temas
                    if (window.panelsManager && typeof window.panelsManager.renderThemesList === 'function') {
                        window.panelsManager.renderThemesList();
                    }

                    // 4. Aba de Rostos
                    if (window.FaceManager && typeof window.FaceManager.renderFaceClusters === 'function') {
                        window.FaceManager.renderFaceClusters();
                    }
                }, 180);
            });
        }

        // Atalho 'a' ou 'A' para abrir o Inspetor de Mídia no lugar do modal
        document.addEventListener("keydown", (e) => {
            const activeTag = document.activeElement?.tagName;
            if (activeTag === "INPUT" || activeTag === "TEXTAREA" || activeTag === "SELECT" || document.activeElement?.isContentEditable) {
                return; // Ignora se o usuário estiver em um input
            }
            
            // Só responde a 'a' ou 'A' puro (sem Ctrl, Cmd, Alt)
            if ((e.key === 'a' || e.key === 'A') && !e.ctrlKey && !e.metaKey && !e.altKey) {
                if (window.isAnyModalOpen && window.isAnyModalOpen()) {
                    return; // Ignora se qualquer modal/overlay estiver aberto
                }
                if (window.activeFocusedPlayer === "program") {
                    return; // Let the timeline handle it
                }
                // Só ativa o Inspetor de Mídia se estiver nas abas de Mídia (Vídeos/Fotos) ou se o Source Player estiver focado
                const activeTab = document.querySelector("#sidebar-left .tab-content.active")?.id;
                const isMediaTab = activeTab === "tab-media" || activeTab === "tab-videos" || activeTab === "tab-photos" || this.mediaInspectorActive;
                if (!isMediaTab && window.activeFocusedPlayer !== "source") {
                    return;
                }
                if (STATE.activeVideo) {
                    e.preventDefault();
                    this.toggleMediaInspector(STATE.activeVideo);
                }
            }
        });

        // Atalho Escape limpa o filtro exclusivo da Barra de Decupagem
        document.addEventListener("keydown", (e) => {
            if (e.key === "Escape" && this._activeDecoupageFilterKey) {
                this.clearDecoupageFilter();
            }
        });

        // Fechar dropdown de modo de decupagem ao clicar fora
        document.addEventListener("click", (e) => {
            if (!e.target.closest(".decoupage-mode-dropdown-container")) {
                getAllLibraryDocuments().forEach(d => {
                    const dd = d.getElementById("decoupage-mode-dropdown");
                    if (dd) dd.classList.remove("show");
                });
            }
        });

        // Setup advanced search button toggle
        const btnToggleAdv = document.getElementById("btn-toggle-advanced-search");
        const advPanel = document.getElementById("advanced-search-panel");
        if (btnToggleAdv && advPanel) {
            btnToggleAdv.addEventListener("click", () => {
                const isVisible = advPanel.style.display === "flex";
                advPanel.style.display = isVisible ? "none" : "flex";
                btnToggleAdv.classList.toggle("active", !isVisible);
                if (!isVisible) {
                    this.populateAdvancedFilterKeys();
                    this.renderSuggestionsChips();
                }
            });
        }
        


        // Add filter button
        const btnAddAdv = document.getElementById("btn-add-adv-filter");
        if (btnAddAdv) {
            btnAddAdv.addEventListener("click", () => {
                const key = document.getElementById("adv-filter-key")?.value;
                const op = document.getElementById("adv-filter-op")?.value;
                let val = document.getElementById("adv-filter-value")?.value.trim();
                if (!key || !val) return;
                
                if (val.includes(" ")) {
                    val = `"${val}"`;
                }
                
                const filterExpr = `${key}${op}${val}`;
                const searchInput = document.getElementById("library-search-input");
                if (searchInput) {
                    let currentVal = searchInput.value.trim();
                    if (currentVal) {
                        searchInput.value = currentVal + " " + filterExpr;
                    } else {
                        searchInput.value = filterExpr;
                    }
                    searchInput.dispatchEvent(new Event("input"));
                    document.getElementById("adv-filter-value").value = "";
                }
            });
        }

        // Connect dormant library-filter-status dropdown
        if (statusSelect) {
            statusSelect.addEventListener("change", () => {
                const val = statusSelect.value;
                const searchInput = document.getElementById("library-search-input");
                if (!searchInput) return;
                
                let query = searchInput.value;
                // Remove existing status filters
                query = query.replace(/\bstatus:\S+/g, "").trim();
                query = query.replace(/\(status:[^)]+\)/g, "").trim();
                
                if (val === "pending") {
                    query = (query ? query + " " : "") + "status:pendente";
                } else if (val === "processed") {
                    query = (query ? query + " " : "") + "(status:asr OR status:visao)";
                } else if (val === "error") {
                    query = (query ? query + " " : "") + "status:erro";
                }
                
                searchInput.value = query;
                searchInput.dispatchEvent(new Event("input"));
            });
        }

        // Connect library-sort-by select to trigger real-time re-sort and persist preference
        const sortSelect = document.getElementById("library-sort-by");
        if (sortSelect) {
            sortSelect.addEventListener("change", () => {
                const val = sortSelect.value;
                if (typeof this.applySort === "function") {
                    this.applySort(val);
                } else {
                    localStorage.setItem("library_sort_by", val);
                    STATE.emit("videosUpdated", STATE.allVideos);
                    if (STATE.allPhotos) STATE.emit("photosUpdated", STATE.allPhotos);
                }
            });
        }

        // Setup Autocomplete
        this.setupAutocomplete();

        // Força foco do player de origem ao clicar na biblioteca
        const sidebarLeft = document.getElementById("sidebar-left");
        if (sidebarLeft) {
            sidebarLeft.addEventListener("click", () => {
                window.activeFocusedPlayer = "source";
            });
        }
    }

    updateSearchPlaceholder(tabId) {
        this.currentTabId = tabId;
        this.populateAdvancedFilterKeys();
        this.renderSuggestionsChips();
        
        const searchInput = document.getElementById("library-search-input");
        if (!searchInput) return;
        
        switch (tabId) {
            case "tab-media":
            case "tab-videos":
            case "tab-photos":
                searchInput.placeholder = "Buscar mídias...";
                break;
            case "tab-themes":
                searchInput.placeholder = "Buscar temas...";
                break;
            case "tab-docs":
                searchInput.placeholder = "Buscar documentos...";
                break;
            case "tab-faces":
                searchInput.placeholder = "Buscar rostos...";
                break;
            default:
                searchInput.placeholder = "Buscar...";
        }
    }

    populateAdvancedFilterKeys() {
        const keySelect = document.getElementById("adv-filter-key");
        if (!keySelect) return;
        keySelect.innerHTML = "";
        
        let options = [];
        const tabId = this.currentTabId || "tab-media";
        if (tabId === "tab-media" || tabId === "tab-videos" || tabId === "tab-photos") {
            options = [
                { value: "tipo", label: "Tipo (fala/bastidores/video/foto)" },
                { value: "status", label: "Status (pendente/asr/visao/erro)" },
                { value: "cat", label: "Categoria (cena/bastidor...)" },
                { value: "pasta", label: "Pasta / Bin" },
                { value: "data", label: "Data / Diária" },
                { value: "duracao", label: "Duração (segundos)" },
                { value: "tag", label: "Tag" },
                { value: "fps", label: "FPS" },
                { value: "res", label: "Resolução" },
                { value: "formato", label: "Formato (raw/jpg/mp4)" }
            ];
        } else if (tabId === "tab-themes") {
            options = [
                { value: "trechos", label: "Qtd. Trechos" }
            ];
        } else if (tabId === "tab-docs") {
            options = [
                { value: "tipo", label: "Tipo Doc (roteiro/pauta/outros)" }
            ];
        } else if (tabId === "tab-faces") {
            options = [
                { value: "nome", label: "Nome" },
                { value: "aparicoes", label: "Aparições" },
                { value: "grupo", label: "Grupo ID" }
            ];
        }
        
        options.forEach(opt => {
            const o = document.createElement("option");
            o.value = opt.value;
            o.textContent = opt.label;
            keySelect.appendChild(o);
        });
    }

    renderSuggestionsChips() {
        const chipsContainer = document.getElementById("advanced-suggestions-chips");
        if (!chipsContainer) return;
        chipsContainer.innerHTML = "";
        
        const tabId = this.currentTabId || "tab-media";
        let items = [];
        if (tabId === "tab-media") items = [...(STATE.allVideos || []), ...(STATE.allPhotos || [])];
        else if (tabId === "tab-videos") items = STATE.allVideos || [];
        else if (tabId === "tab-photos") items = STATE.allPhotos || [];
        else if (tabId === "tab-docs") items = this.allDocuments || [];
        else if (tabId === "tab-themes") items = window.panelsManager?.allThemes || [];
        else if (tabId === "tab-faces") items = FaceManager?.allClusters || [];
        
        const suggestions = getAvailableSuggestions(items, tabId);
        if (suggestions.length === 0) {
            chipsContainer.innerHTML = `<span style="color:var(--text-muted); font-size:var(--fs-9); padding: var(--sp-4);">Nenhuma tag sugerida para este material.</span>`;
            return;
        }
        
        suggestions.slice(0, 20).forEach(s => {
            const chip = document.createElement("span");
            chip.className = `adv-suggestion-chip category-${s.category.toLowerCase().replace(/\//g, "-")}`;
            chip.innerHTML = `${s.value} <span class="chip-count">${s.count}</span>`;
            chip.title = `Filtrar por ${s.value} (${s.count} ocorrências)`;
            chip.addEventListener("click", () => {
                const searchInput = document.getElementById("library-search-input");
                if (searchInput) {
                    let query = searchInput.value.trim();
                    if (query) {
                        if (!query.includes(s.value)) {
                            query += " " + s.value;
                        }
                    } else {
                        query = s.value;
                    }
                    searchInput.value = query;
                    searchInput.dispatchEvent(new Event("input"));
                }
            });
            chipsContainer.appendChild(chip);
        });
    }

    setupAutocomplete() {
        const searchInput = document.getElementById("library-search-input");
        const dropdown = document.getElementById("library-autocomplete-dropdown");
        if (!searchInput || !dropdown) return;
        
        let activeIdx = -1;
        let visibleItems = [];
        
        const closeDropdown = () => {
            dropdown.style.display = "none";
            activeIdx = -1;
        };
        
        const updateDropdown = () => {
            const query = searchInput.value.trim();
            
            // Só mostra sugestões quando há pelo menos 1 caractere digitado
            if (!query) {
                closeDropdown();
                return;
            }
            
            const lastWord = query.split(/\s+/).pop().toLowerCase();
            
            const tabId = this.currentTabId || "tab-media";
            let items = [];
            if (tabId === "tab-media") items = [...(STATE.allVideos || []), ...(STATE.allPhotos || [])];
            else if (tabId === "tab-videos") items = STATE.allVideos || [];
            else if (tabId === "tab-photos") items = STATE.allPhotos || [];
            else if (tabId === "tab-docs") items = this.allDocuments || [];
            else if (tabId === "tab-themes") items = window.panelsManager?.allThemes || [];
            else if (tabId === "tab-faces") items = FaceManager?.allClusters || [];
            
            const suggestions = getAvailableSuggestions(items, tabId);
            
            // Filtra pelo que o usuário está digitando atualmente
            let matches = suggestions;
            if (lastWord) {
                matches = suggestions.filter(s => {
                    return s.displayLabel.toLowerCase().includes(lastWord) ||
                           s.value.toLowerCase().includes(lastWord);
                });
            }
            
            if (matches.length === 0) {
                closeDropdown();
                return;
            }
            
            dropdown.innerHTML = "";
            visibleItems = matches.slice(0, 10);
            
            let currentCategory = "";
            visibleItems.forEach((item, idx) => {
                if (item.category !== currentCategory) {
                    currentCategory = item.category;
                    const catHeader = document.createElement("div");
                    catHeader.className = "autocomplete-suggestion-category";
                    catHeader.textContent = currentCategory;
                    dropdown.appendChild(catHeader);
                }
                
                const row = document.createElement("div");
                row.className = "autocomplete-suggestion-item" + (idx === activeIdx ? " active" : "");
                row.innerHTML = `
                    <span>${item.displayLabel}</span>
                    <span class="suggestion-count">${item.count}</span>
                `;
                
                row.addEventListener("mousedown", (e) => {
                    e.preventDefault();
                    selectSuggestion(item);
                });
                
                dropdown.appendChild(row);
            });
            
            dropdown.style.display = "block";
        };
        
        const selectSuggestion = (item) => {
            const currentVal = searchInput.value;
            const words = currentVal.split(/\s+/);
            words.pop();
            words.push(item.insertValue);
            searchInput.value = words.join(" ") + " ";
            searchInput.dispatchEvent(new Event("input"));
            // Mantém o dropdown aberto e atualiza sugestões após seleção
            searchInput.focus();
            setTimeout(() => {
                activeIdx = -1;
                updateDropdown();
            }, 50);
        };
        
        searchInput.addEventListener("input", () => {
            activeIdx = -1;
            updateDropdown();
        });
        
        searchInput.addEventListener("blur", () => {
            setTimeout(closeDropdown, 200);
        });
        
        searchInput.addEventListener("keydown", (e) => {
            if (dropdown.style.display === "none") return;
            
            const rows = dropdown.querySelectorAll(".autocomplete-suggestion-item");
            
            if (e.key === "ArrowDown") {
                e.preventDefault();
                activeIdx = (activeIdx + 1) % visibleItems.length;
                rows.forEach((r, idx) => {
                    if (idx === activeIdx) {
                        r.classList.add("active");
                        r.scrollIntoView({ block: "nearest" });
                    } else {
                        r.classList.remove("active");
                    }
                });
            } else if (e.key === "ArrowUp") {
                e.preventDefault();
                activeIdx = (activeIdx - 1 + visibleItems.length) % visibleItems.length;
                rows.forEach((r, idx) => {
                    if (idx === activeIdx) {
                        r.classList.add("active");
                        r.scrollIntoView({ block: "nearest" });
                    } else {
                        r.classList.remove("active");
                    }
                });
            } else if (e.key === "Enter") {
                if (activeIdx >= 0 && activeIdx < visibleItems.length) {
                    e.preventDefault();
                    selectSuggestion(visibleItems[activeIdx]);
                }
            } else if (e.key === "Escape") {
                e.preventDefault();
                closeDropdown();
            }
        });
    }

    async reloadData() {
        try {
            const projectId = STATE.currentProjectId || 1;
            try {
                const binsResp = await CapIAuAPI.fetchProjectBins(projectId);
                if (binsResp && Array.isArray(binsResp.bins)) {
                    window.projectBinsList = binsResp.bins;
                }
            } catch (err) {
                console.warn("[LibraryManager] Falha ao carregar bins:", err);
            }

            const videos = await CapIAuAPI.fetchVideos(projectId);
            const subclips = getProjectSubclips(projectId);
            STATE.allVideos = videos.concat(subclips);
            const photos = await CapIAuAPI.fetchPhotos(projectId);
            STATE.allPhotos = photos;
            marcarCopiasCortadas(STATE.allVideos, this._copiasCortadas?.projeto === projectId ? this._copiasCortadas.avisos : {});
            this.scheduleRenderMedia();
            this.conferirCopias(projectId);
            if (window.libraryScrollIndex) {
                window.libraryScrollIndex.colorExtractor?.initForProject(projectId);
                window.libraryScrollIndex.requestRibbonRedraw();
            }
            await this.loadDocuments();
            this.checkFailedMediaCount();
        } catch (e) {
            console.error("[LibraryManager] Falha ao recarregar mídias:", e);
        }
    }

    /** Cópias de trabalho cortadas: chega depois da lista, para a biblioteca não esperar a medida. */
    async conferirCopias(projectId) {
        if (this._conferindoCopias === projectId) return;
        this._conferindoCopias = projectId;
        try {
            const { avisos } = await CapIAuAPI.fetchProxiesCortados(projectId);
            if ((STATE.currentProjectId || 1) !== projectId) return;
            this._copiasCortadas = { projeto: projectId, avisos: avisos || {} };
            if (!marcarCopiasCortadas(STATE.allVideos, avisos || {})) return;
            this.scheduleRenderMedia({ preserveScroll: true });
            const aberto = STATE.activeVideo && STATE.allVideos.find(v => v.id === STATE.activeVideo.id);
            if (aberto) {
                STATE.activeVideo.aviso_copia = aberto.aviso_copia;
                this.mostrarAvisoCopia(aberto);
            }
        } catch (e) {
            console.warn("[LibraryManager] Falha ao conferir as cópias de trabalho:", e);
        } finally {
            this._conferindoCopias = null;
        }
    }

    isMediaFailed(v) {
        if (!v) return false;
        if (v.status === "analyzing" || v.status === "processing" || v.status === "transcribing" || v.status === "pending") {
            return false;
        }
        const vText = ((v.summary || '') + ' ' + (v.description || '') + ' ' + (v.title || '')).toLowerCase();
        const errorKeys = [
            'análise visual falhou', 'análise falhou', 'sistema de análise', 'falha visual', 'erro de captura',
            'não foi possível', 'chroma', 'croma', 'tela verde', 'artefato', 'distorção', 'distorcao', 'corrompido'
        ];
        return v.status === "error" || errorKeys.some(k => vText.includes(k));
    }

    async handleFailedButtonClick() {
        const btn = document.getElementById("btn-reanalyze-failed");
        if (!btn) return;

        if (!this.isFailedFilterActive) {
            // Estágio 1 -> Estágio 2: Efeito pulso + spinner + ativa filtro para mídias com falha
            btn.classList.add("btn-thumb-click-pulse");
            const iconEl = btn.querySelector("i");
            if (iconEl) iconEl.className = "fa-solid fa-circle-notch fa-spin";

            const allVideos = STATE.allVideos || [];
            const failedVideos = allVideos.filter(v => this.isMediaFailed(v));

            this.selectedFailedIds = new Set(failedVideos.map(v => v.id));
            this.isFailedFilterActive = true;

            this.renderVideos(allVideos);

            setTimeout(() => {
                if (iconEl) iconEl.className = "fa-solid fa-arrows-rotate";
                btn.classList.remove("btn-thumb-click-pulse");
                this.checkFailedMediaCount();
            }, 300);

            if (window.showToast) {
                window.showToast(`Exibindo ${failedVideos.length} mídias com falha. Clique em 'Voltar' ou pressione Esc / Ctrl+Z para sair.`, "info");
            }
        } else {
            // Estágio 2 -> Estágio 3: Dispara reanálise dos selecionados ou encerra filtro se nada selecionado
            if (this.selectedFailedIds.size === 0) {
                this.exitFailedFilter();
                if (window.showToast) window.showToast("Nenhuma mídia selecionada. Filtro de falhas encerrado (exibindo todas as mídias).", "info");
                return;
            }

            const selectedIdsArray = Array.from(this.selectedFailedIds);

            // Animação voadora p/ MLD (Tasks)
            if (window.flyToTasksAnimation) {
                window.flyToTasksAnimation(btn);
            }

            // Abre / expande MLD e alterna p/ Tarefas
            if (window.openTasksDrawerAndSwitchTab) {
                window.openTasksDrawerAndSwitchTab();
            }

            try {
                const res = await fetch(`/api/media/reanalyze-failed?project_id=${STATE.currentProjectId || ''}`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ media_ids: selectedIdsArray })
                });
                const data = await res.json();
                if (window.showToast) window.showToast(`Reanálise iniciada para ${data.count || selectedIdsArray.length} vídeos!`, "info");

                // Força atualização imediata do feed de tarefas no MLD
                if (window.panelsManager && window.panelsManager.refreshTasks) {
                    window.panelsManager.refreshTasks();
                    setTimeout(() => window.panelsManager && window.panelsManager.refreshTasks(), 600);
                    setTimeout(() => window.panelsManager && window.panelsManager.refreshTasks(), 1500);
                }

                this.exitFailedFilter();
                this.reloadData();
            } catch (err) {
                console.error("Erro ao disparar reanálise selecionada:", err);
                if (window.showToast) window.showToast("Erro ao disparar reanálise: " + err.message, "error");
            }
        }
    }

    selectAllFailedMedia() {
        const allVideos = STATE.allVideos || [];
        const failedVideos = allVideos.filter(v => this.isMediaFailed(v));
        this.selectedFailedIds = new Set(failedVideos.map(v => v.id));
        this.renderVideos(allVideos);
        this.checkFailedMediaCount();
    }

    deselectAllFailedMedia() {
        this.selectedFailedIds.clear();
        const allVideos = STATE.allVideos || [];
        this.renderVideos(allVideos);
        this.checkFailedMediaCount();
    }

    exitFailedFilter() {
        this.isFailedFilterActive = false;
        this.selectedFailedIds.clear();
        const allVideos = STATE.allVideos || [];
        this.renderVideos(allVideos);
        this.checkFailedMediaCount();
    }

    async checkFailedMediaCount() {
        try {
            const allVideos = STATE.allVideos || [];
            const analyzingCount = allVideos.filter(v => v.status === "analyzing" || v.status === "processing" || v.status === "pending").length;
            const btnCancelAnalyses = document.getElementById("btn-cancel-all-analyses");
            if (btnCancelAnalyses) {
                btnCancelAnalyses.style.display = (analyzingCount > 0) ? "inline-flex" : "none";
            }

            const res = await fetch(`/api/media/failed-count?project_id=${STATE.currentProjectId || ''}`);
            if (!res.ok) return;
            const data = await res.json();
            document.dispatchEvent(new CustomEvent("capiau:failed-count", { detail: { count: data.count || 0 } }));
            
            const btn = document.getElementById("btn-reanalyze-failed");
            const badge = document.getElementById("failed-count-badge");
            const btnSelectAll = document.getElementById("btn-select-all-failed");
            const btnDeselectAll = document.getElementById("btn-deselect-all-failed");
            const btnExitFilter = document.getElementById("btn-exit-failed-filter");
            const banner = document.getElementById("failed-media-banner");
            const bannerCount = document.getElementById("banner-failed-count");

            if (data.count > 0 || this.isFailedFilterActive) {
                if (btn) btn.style.display = "inline-flex";
                if (bannerCount) bannerCount.textContent = data.count;
                if (banner) banner.style.display = "flex";

                if (this.isFailedFilterActive) {
                    // Estado Amarelo (Filtrado / Selecionando)
                    if (btn) {
                        btn.className = "lib-action-btn state-filtering-failures";
                        btn.setAttribute("data-tooltip", `Iniciar Reanálise (${this.selectedFailedIds.size} mídias)`);
                    }
                    if (badge) badge.textContent = this.selectedFailedIds.size;
                    if (btnSelectAll) btnSelectAll.style.display = "inline-flex";
                    if (btnDeselectAll) btnDeselectAll.style.display = "inline-flex";
                    if (btnExitFilter) btnExitFilter.style.display = "inline-flex";
                } else {
                    // Estado Vermelho (Visão com falha detectada)
                    if (btn) {
                        btn.className = "lib-action-btn btn-flat-rose state-has-failures";
                        btn.setAttribute("data-tooltip", "Ver falhas na biblioteca");
                    }
                    if (badge) badge.textContent = data.count;
                    if (btnSelectAll) btnSelectAll.style.display = "none";
                    if (btnDeselectAll) btnDeselectAll.style.display = "none";
                    if (btnExitFilter) btnExitFilter.style.display = "none";
                }
            } else {
                if (btn) btn.style.display = "none";
                if (btnSelectAll) btnSelectAll.style.display = "none";
                if (btnDeselectAll) btnDeselectAll.style.display = "none";
                if (btnExitFilter) btnExitFilter.style.display = "none";
                if (banner) banner.style.display = "none";
            }
        } catch (err) {
            console.error("[LibraryManager] Erro ao checar contagem de falhas:", err);
        }
    }

    async loadDocuments() {
        if (!this.docsListEl) return;
        this.docsListEl.innerHTML = "<div class='loading' style='font-size:var(--fs-11); color:var(--text-muted);'>Carregando documentos...</div>";
        try {
            const docs = await CapIAuAPI.fetchDocuments(STATE.currentProjectId);
            this.allDocuments = docs;
            this.renderDocuments(docs);
        } catch (e) {
            this.docsListEl.innerHTML = "<div style='color:var(--text-muted); font-size:var(--fs-11); padding:var(--sp-8);'>Nenhum documento cadastrado. Importe um roteiro acima!</div>";
        }
    }

    renderDocuments(docs, options = {}) {
        if (!this.docsListEl) return;
        const container = this.getScrollContainer();
        const shouldPreserveScroll = options.preserveScroll !== false;
        const savedScroll = (shouldPreserveScroll && container)
            ? (this.tabScrollPositions?.["tab-docs"] !== undefined ? this.tabScrollPositions["tab-docs"] : container.scrollTop)
            : 0;

        this.docsListEl.innerHTML = "";
        
        if (!docs || docs.length === 0) {
            this.docsListEl.innerHTML = "<div style='color:var(--text-muted); font-size:var(--fs-11); padding:var(--sp-8);'>Nenhum documento cadastrado. Importe um roteiro acima!</div>";
            return;
        }

        // Apply search input query filter (aba destacada numa janela usa a busca própria — F5b)
        const searchInput = document.getElementById("library-search-input");
        const query = window.dockTabSearchQuery?.("tab-docs") ?? (searchInput ? searchInput.value.trim() : "");
        
        let filtered = docs;
        if (query) {
            const ast = parseQuery(query);
            if (ast) {
                filtered = docs.filter(doc => evaluateAST(ast, doc, "tab-docs"));
            }
        }
        
        if (filtered.length === 0) {
            this.docsListEl.innerHTML = "<div style='color:var(--text-muted); font-size:var(--fs-11); padding:var(--sp-8);'>Nenhum documento encontrado.</div>";
            return;
        }
        
        filtered.forEach(doc => {
            const card = document.createElement("div");
            card.className = "media-card";
            card.setAttribute("data-doc-id", doc.id);
            card.style.display = "flex";
            card.style.alignItems = "center";
            card.style.justifyContent = "space-between";
            card.style.padding = "8px 10px";
            card.style.gap = "8px";
            card.style.cursor = "pointer";
            card.style.marginBottom = "6px";
            card.setAttribute("data-tooltip", "Abrir no Leitor");
            
            let docIcon = "fa-file-lines";
            if (doc.doc_type === "script") docIcon = "fa-scroll";
            else if (doc.doc_type === "outline") docIcon = "fa-list-ol";
            else if (doc.doc_type === "notes") docIcon = "fa-clipboard";

            const safeFilename = escapeHtml(doc.filename || "");
            const jsFilename = String(doc.filename || "").replace(/\\/g, "\\\\").replace(/'/g, "\\'");
            const extractBtn = doc.doc_type === "script"
                ? `<button class="btn-card-action doc-extract-btn" data-doc-id="${doc.id}" style="color:var(--color-violet); background:transparent; border:none; cursor:pointer;" onclick="event.stopPropagation(); window.startScriptExtraction(${doc.id}, '${jsFilename}')" data-tooltip="Extrair estrutura (cenas e personagens)"><i class="fa-solid fa-diagram-project"></i></button>`
                : "";
            const extractBadge = doc.doc_type === "script"
                ? `<span class="doc-extract-badge" data-doc-id="${doc.id}" style="font-size:var(--fs-9); color:var(--color-violet);"></span>`
                : "";

            card.innerHTML = `
                <div style="display:flex; align-items:center; gap:var(--sp-8); min-width:0; flex:1;">
                    <i class="fa-solid ${docIcon}" style="color: var(--accent); font-size: var(--fs-14);"></i>
                    <div style="display:flex; flex-direction:column; min-width:0; flex:1;">
                        <span style="font-size:var(--fs-12); font-weight:600; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--text-primary);" data-tooltip="${safeFilename}">${safeFilename}</span>
                        <span style="font-size:var(--fs-9); color:var(--text-muted); text-transform:capitalize;">${doc.doc_type === 'script' ? 'Roteiro' : escapeHtml(doc.doc_type)}</span>
                        ${extractBadge}
                    </div>
                </div>
                <div style="display:flex; align-items:center; gap:var(--sp-2); flex-shrink:0;">
                    <button class="btn-card-action doc-open-reader-btn" data-doc-id="${doc.id}" style="color:var(--accent); background:transparent; border:none; cursor:pointer;" data-tooltip="Abrir no Leitor"><i class="fa-solid fa-book-open"></i></button>
                    ${extractBtn}
                    <button class="btn-card-action" style="color:var(--color-rose); background:transparent; border:none; cursor:pointer;" onclick="event.stopPropagation(); window.deleteDocument(${doc.id})" data-tooltip="Deletar Documento"><i class="fa-solid fa-trash-can"></i></button>
                </div>
            `;

            card.addEventListener("click", (e) => {
                if (e.target.closest(".btn-card-action")) return;
                window.openDocumentInReader?.(doc.id);
            });
            card.querySelector(".doc-open-reader-btn")?.addEventListener("click", (e) => {
                e.stopPropagation();
                window.openDocumentInReader?.(doc.id);
            });

            this.docsListEl.appendChild(card);

            if (doc.doc_type === "script") {
                this.refreshExtractionBadge(doc.id);
            }
        });

        if (shouldPreserveScroll && container) {
            const isTabActive = this.docsListEl.closest(".tab-content")?.classList.contains("active");
            const win = container?.ownerDocument?.defaultView || window;
            if (isTabActive && savedScroll > 0) {
                container.scrollTop = savedScroll;
                win.requestAnimationFrame(() => {
                    container.scrollTop = savedScroll;
                    win.requestAnimationFrame(() => {
                        container.scrollTop = savedScroll;
                    });
                });
            }
            this.tabScrollPositions = this.tabScrollPositions || {};
            this.tabScrollPositions["tab-docs"] = savedScroll;
        }
    }

    /** Consulta a última rodada de extração do doc e atualiza o badge/título do
     * botão sem bloquear a renderização inicial da lista de documentos. */
    async refreshExtractionBadge(docId) {
        try {
            const ext = await CapIAuAPI.fetchDocExtraction(docId);
            const badge = this.docsListEl.querySelector(`.doc-extract-badge[data-doc-id="${docId}"]`);
            const btn = this.docsListEl.querySelector(`.doc-extract-btn[data-doc-id="${docId}"]`);
            if (!badge || !btn) return;

            if (ext.status === "done") {
                const scenesResp = await CapIAuAPI.fetchScenes(STATE.currentProjectId, docId);
                const n = scenesResp.scenes ? scenesResp.scenes.length : 0;
                badge.textContent = n > 0 ? `${n} cenas extraídas — ver/curar` : "Sem cenas (documento em prosa)";
                if (n > 0) {
                    badge.style.cursor = "pointer";
                    badge.style.textDecoration = "underline";
                    // Cenas continuam curadas inline (#script-structure); entidades sugeridas
                    // pela mesma extração migraram para o painel dedicado (E-B).
                    badge.onclick = () => {
                        this.showScriptStructure(docId);
                        if (window.EntityManager) window.EntityManager.openEntitiesModal({ status: "suggested" });
                    };
                }
                btn.title = "Reextrair estrutura";
            } else if (ext.status === "error") {
                badge.textContent = "Falha na última extração — tentar de novo";
                badge.style.color = "var(--color-rose)";
            } else if (ext.status === "running") {
                badge.textContent = "Extraindo…";
            }
        } catch (e) {
            // Falha silenciosa: o badge fica vazio, o botão continua funcional.
        }
    }

    /** Reconsulta o status da rodada a cada 2s enquanto ela estiver 'running', para o
     * badge acompanhar a extração sem o usuário precisar recarregar a aba. */
    async pollExtraction(docId, attemptsLeft) {
        if (attemptsLeft <= 0) return;
        await this.refreshExtractionBadge(docId);
        try {
            const ext = await CapIAuAPI.fetchDocExtraction(docId);
            if (ext.status === "running") {
                setTimeout(() => this.pollExtraction(docId, attemptsLeft - 1), 2000);
            }
        } catch (e) {
            // Para de tentar silenciosamente — o usuário ainda vê a aba Tarefas.
        }
    }

    /** Busca as cenas do doc e renderiza a curadoria em massa. Entidades sugeridas
     * pela mesma extração migraram para o painel dedicado "Entidades do Projeto"
     * (E-B) — não têm mais UI própria aqui, evitando curadoria duplicada. */
    async showScriptStructure(docId) {
        const section = document.getElementById("script-structure");
        if (!section) return;

        section.style.display = "flex";
        section.innerHTML = `<div style="font-size:var(--fs-11); color:var(--text-muted);">Carregando estrutura…</div>`;

        try {
            const scenesResp = await CapIAuAPI.fetchScenes(STATE.currentProjectId, docId, true);
            this.renderScriptStructureSection(docId, scenesResp.scenes || []);
        } catch (e) {
            section.innerHTML = `<div style="font-size:var(--fs-11); color:var(--color-rose); padding:var(--sp-8);">Erro ao carregar estrutura: ${e.message}</div>`;
        }
    }

    renderScriptStructureSection(docId, scenes) {
        const section = document.getElementById("script-structure");
        if (!section) return;
        section.dataset.docId = docId;

        const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

        const visibleScenes = scenes.filter(s => s.status !== "rejected");
        const sceneRows = visibleScenes.map(s => `
            <label style="display:flex; align-items:flex-start; gap:var(--sp-6); font-size:var(--fs-11); padding:var(--sp-4) 0; cursor:pointer;">
                <input type="checkbox" class="curation-scene-check" data-scene-id="${s.id}" style="margin-top:var(--sp-2);">
                <span>
                    <strong>${s.number}. ${esc(s.heading || "(sem título)")}</strong>${s.status === "confirmed" ? ' <span style="color:var(--color-emerald);">✓ confirmada</span>' : ""}
                    <br><span style="color:var(--text-muted);">${esc(s.synopsis || "")}</span>
                </span>
            </label>
        `).join("") || `<div style="font-size:var(--fs-11); color:var(--text-muted); padding:var(--sp-4) 0;">Nenhuma cena extraída.</div>`;

        section.innerHTML = `
            <div style="display:flex; align-items:center; justify-content:space-between;">
                <span style="font-size:var(--fs-11); font-weight:700; color:var(--text-primary);"><i class="fa-solid fa-diagram-project"></i> Estrutura extraída</span>
                <button onclick="window.closeScriptStructure()" style="background:transparent; border:none; color:var(--text-muted); cursor:pointer; font-size:var(--fs-12);" title="Fechar"><i class="fa-solid fa-xmark"></i></button>
            </div>

            <div style="display:flex; flex-direction:column; gap:var(--sp-2);">
                <div style="font-size:var(--fs-10); font-weight:700; color:var(--color-violet); text-transform:uppercase;">Cenas (${visibleScenes.length})</div>
                <div style="max-height:220px; overflow-y:auto; border:1px solid var(--border-glass); border-radius:6px; padding:var(--sp-4) var(--sp-8);">${sceneRows}</div>
                <div style="display:flex; gap:var(--sp-6); margin-top:var(--sp-4);">
                    <button class="btn-secondary" style="font-size:var(--fs-10); padding:var(--sp-4) var(--sp-8);" onclick="window.applySceneCuration('confirmed')">Aceitar selecionadas</button>
                    <button class="btn-secondary" style="font-size:var(--fs-10); padding:var(--sp-4) var(--sp-8);" onclick="window.applySceneCuration('rejected')">Rejeitar selecionadas</button>
                    <button class="btn-secondary" style="font-size:var(--fs-10); padding:var(--sp-4) var(--sp-8);" onclick="window.applySceneCuration('confirmed', true)">Aceitar todas</button>
                </div>
            </div>

            <div style="margin-top:var(--sp-6);">
                <button class="btn-secondary" style="font-size:var(--fs-10); padding:var(--sp-4) var(--sp-8);" onclick="window.EntityManager.openEntitiesModal({status:'suggested'})"><i class="fa-solid fa-address-card"></i> Ver personagens / locações / objetos sugeridos</button>
            </div>
        `;
    }

    /**
     * Revela um vídeo na biblioteca (aba Vídeos): abre a aba de vídeos, expande as
     * pastas ancestrais no tree, seleciona o card, rola até ele e dá um pulso visual.
     * Usado pelo clique numa tarefa. Retorna false se o vídeo não estiver na biblioteca.
     */
    revealVideoById(videoId) {
        const video = (STATE.allVideos || []).find(v => v.id === videoId);
        if (!video) return false;

        const targetDoc = (window.popoutWindows?.["sidebar-left"]?.document && !window.popoutWindows["sidebar-left"].closed)
            ? window.popoutWindows["sidebar-left"].document
            : (this.activeDoc || document);
        const targetWin = targetDoc?.defaultView || window;
        const tabBtn = targetDoc.querySelector('.sidebar-left .tab-btn[data-tab="tab-media"]');
        if (tabBtn) tabBtn.click();

        // Expande os bins ancestrais do item (caminho virtual, nao mais o de disco)
        const vPath = getItemVirtualFolder(video);
        if (vPath && vPath !== "root") {
            const parts = vPath.replace(/^root\/?/, "").split("/").filter(Boolean);
            let currentPath = "root";
            for (const part of parts) {
                currentPath = currentPath + "/" + part;
                openFoldersSet.add(currentPath);
            }
            saveOpenFoldersState();
        }

        STATE.activeVideo = video;
        this.renderMedia();

        flushAllPendingChunks(); // o card alvo pode estar num bloco ainda nao montado

        targetWin.requestAnimationFrame(() => {
            const card = targetDoc.querySelector(`.gallery-item[data-video-id="${videoId}"], .media-card.tree-file-item[data-video-id="${videoId}"], [data-video-id="${videoId}"]`);
            if (card) {
                card.scrollIntoView({ block: "center", behavior: "smooth" });
                applyRevealPulse(card);
            }
        });
        return true;
    }

    /** Revela uma foto na aba Fotos: rola até o card e dá o pulso visual. */
    revealPhotoById(photoId) {
        const photo = (STATE.allPhotos || []).find(p => p.id === photoId);
        if (!photo) return false;

        const targetDoc = (window.popoutWindows?.["sidebar-left"]?.document && !window.popoutWindows["sidebar-left"].closed)
            ? window.popoutWindows["sidebar-left"].document
            : (this.activeDoc || document);
        const targetWin = targetDoc?.defaultView || window;
        const tabBtn = targetDoc.querySelector('.sidebar-left .tab-btn[data-tab="tab-media"]');
        if (tabBtn) tabBtn.click();

        const vPath = getItemVirtualFolder(photo);
        if (vPath && vPath !== "root") {
            const parts = vPath.replace(/^root\/?/, "").split("/").filter(Boolean);
            let currentPath = "root";
            for (const part of parts) {
                currentPath = currentPath + "/" + part;
                openFoldersSet.add(currentPath);
            }
            saveOpenFoldersState();
            this.renderMedia();
        }
        STATE.activePhoto = photo;

        flushAllPendingChunks();

        targetWin.requestAnimationFrame(() => {
            const card = targetDoc.querySelector(`[data-photo-id="${photoId}"]`);
            if (card) {
                card.scrollIntoView({ block: "center", behavior: "smooth" });
                applyRevealPulse(card);
            }
        });
        return true;
    }

    renderMedia(options = {}) {
        const targetEl = (this.activeDoc || document).getElementById("media-tree-list") || document.getElementById("media-tree-list") || this.videoListEl;
        if (!targetEl) return;
        const container = this.getScrollContainer();
        const shouldPreserveScroll = options.preserveScroll !== false;
        const savedScroll = (shouldPreserveScroll && container)
            ? (this.tabScrollPositions?.["tab-media"] !== undefined ? this.tabScrollPositions["tab-media"] : container.scrollTop)
            : 0;

        cancelPendingChunkJobs();
        targetEl.innerHTML = "";
        refreshRenderContext();

        // Aplica modo de visualização e zoom persistidos diretamente no container
        const savedMode = localStorage.getItem("lib-pref-view-mode") || "gallery";
        targetEl.classList.remove("view-mode-grid", "view-mode-gallery");
        if (savedMode === "grid") targetEl.classList.add("view-mode-grid");
        else if (savedMode === "gallery") targetEl.classList.add("view-mode-gallery");

        const savedZoom = parseInt(localStorage.getItem("lib-pref-zoom")) || 110;
        targetEl.style.setProperty("--thumb-width", `${savedZoom}px`);
        targetEl.style.setProperty("--thumb-height", `${Math.round(savedZoom * 9 / 16)}px`);
        targetEl.style.setProperty("--gallery-item-height", `${Math.max(60, Math.min(300, savedZoom))}px`);
        const savedGap = localStorage.getItem("gallery-pref-gap") || "2";
        targetEl.style.setProperty("--gallery-gap", `${savedGap}px`);
        updateZoomTier(targetEl, savedZoom);

        const rawVids = (STATE.allVideos || []).filter(v => !v.is_subclip);
        const subclips = getProjectSubclips();
        const projectMattes = loadColorMattes(STATE.currentProjectId || getActiveProjectId());
        const allVids = rawVids.concat(subclips).concat(projectMattes);
        const allPhotos = STATE.allPhotos || [];

        // Atualiza contadores dos chips de tipo e tooltips com nome e contagem de mídias
        getAllLibraryDocuments().forEach(doc => {
            try {
                const countAll = allVids.length + allPhotos.length;
                const countVideo = allVids.length;
                const countPhoto = allPhotos.length;
                const countAudio = 0;

                const countAllEl = doc.getElementById("count-all");
                const countVideoEl = doc.getElementById("count-video");
                const countPhotoEl = doc.getElementById("count-photo");
                const countAudioEl = doc.getElementById("count-audio");

                if (countAllEl) countAllEl.textContent = `${countAll}`;
                if (countVideoEl) countVideoEl.textContent = `${countVideo}`;
                if (countPhotoEl) countPhotoEl.textContent = `${countPhoto}`;
                if (countAudioEl) countAudioEl.textContent = `${countAudio}`;

                const chipAll = doc.querySelector('.media-type-filter-chips .chip-filter[data-type-filter="all"]');
                const chipVideo = doc.querySelector('.media-type-filter-chips .chip-filter[data-type-filter="video"]');
                const chipPhoto = doc.querySelector('.media-type-filter-chips .chip-filter[data-type-filter="photo"]');
                const chipAudio = doc.querySelector('.media-type-filter-chips .chip-filter[data-type-filter="audio"]');

                if (chipAll) chipAll.setAttribute("data-tooltip", `Todos (${countAll})`);
                if (chipVideo) chipVideo.setAttribute("data-tooltip", `Vídeos (${countVideo})`);
                if (chipPhoto) chipPhoto.setAttribute("data-tooltip", `Fotos (${countPhoto})`);
                if (chipAudio) chipAudio.setAttribute("data-tooltip", `Áudios (${countAudio})`);
            } catch (e) {}
        });

        // Marca a origem de cada item uma unica vez: video e foto compartilham
        // a mesma arvore agora, e adivinhar o tipo por `duration` dava falso negativo.
        for (const v of allVids) v._mediaKind = (v.kind === "color_matte") ? "color_matte" : "video";
        for (const ph of allPhotos) ph._mediaKind = "photo";

        // Filtro por chip de tipo
        let items = [];
        const typeFilter = this.activeTypeFilter || "all";
        if (typeFilter === "video") {
            items = allVids.slice();
        } else if (typeFilter === "photo") {
            items = allPhotos.slice();
        } else if (typeFilter === "audio") {
            items = [];
        } else {
            items = allVids.concat(allPhotos);
        }

        // Filtro da barra de busca (AST resolvido em refreshRenderContext)
        if (renderCtx.ast) {
            items = items.filter(it => evaluateAST(renderCtx.ast, it, "tab-media"));
        }

        if (items.length === 0) {
            targetEl.innerHTML = `<div class="empty-state-text">Nenhuma mídia encontrada com os filtros atuais.</div>`;
            return;
        }

        if (savedMode === "gallery") {
            this.renderGalleryMode(items, targetEl);
        } else {
            const tree = buildTree(items);
            lastRenderedTree = tree;
            if (tree.isRoot && tree.name === "Biblioteca") {
                appendChildrenChunked(tree, getSortedChildrenKeys(tree), targetEl, 0);
            } else {
                const fragment = document.createDocumentFragment();
                renderTreeNode(tree, fragment, 0);
                targetEl.appendChild(fragment);
            }
        }

        if (shouldPreserveScroll && container) {
            const isTabActive = targetEl.closest(".tab-content")?.classList.contains("active");
            const win = container?.ownerDocument?.defaultView || window;
            if (isTabActive && savedScroll > 0) {
                container.scrollTop = savedScroll;
                win.requestAnimationFrame(() => {
                    container.scrollTop = savedScroll;
                });
            }
            this.tabScrollPositions = this.tabScrollPositions || {};
            this.tabScrollPositions["tab-media"] = savedScroll;
        }
    }

    /**
     * Renderiza a biblioteca no Modo Galeria Clean (estilo Google Fotos).
     * Mosaico flex justified edge-to-edge, sem caixas de cards ou textos fixos,
     * agrupamento flexível (diárias, pastas ou contínuo), play em hover singleton,
     * scrubbing com Ctrl e Alt, e suporte a rotação.
     */
    renderGalleryMode(items, targetEl) {
        if (!items || items.length === 0) {
            targetEl.innerHTML = `<div class="empty-state-text">Nenhuma mídia encontrada com os filtros atuais.</div>`;
            return;
        }

        // Garante que o controller de interação global da galeria esteja ativo
        if (!window._galleryController) {
            window._galleryController = new GalleryInteractionController();
        }
        window._galleryController.stopAllHover();

        const groupingMode = localStorage.getItem("gallery-pref-grouping") || "date";
        const sortBy = renderCtx.sortBy || localStorage.getItem("library_sort_by") || "keyword_asc";
        const sortedItems = items.slice().sort((a, b) => compareMediaItems(a, b, sortBy));
        const showKeywordPill = localStorage.getItem("gallery-pref-show-keyword") === "true";
        
        // Agrupa os itens respeitando a ordenação ativa
        let groups = [];
        if (groupingMode === "color_scenes") {
            const allVideos = STATE.allVideos || [];
            const allPhotos = STATE.allPhotos || [];
            const extractor = this.colorExtractor || window.libraryScrollIndex?.colorExtractor;
            const itemsWithColors = sortedItems.map((item, idx) => {
                let col = "#64748b";
                if (extractor) {
                    col = (item._mediaKind === "photo" || item.duration === undefined)
                        ? extractor.getPhotoColor(item)
                        : extractor.getVideoColor(item);
                }
                return { index: idx, item, color: col || "#64748b" };
            });
            const rawBlocks = coalesceColorBlocks(itemsWithColors);
            groups = rawBlocks.map((b, bIdx) => {
                const desc = getColorDescriptor(b.color);
                const dur = b.items.reduce((acc, it) => acc + (it.item.duration || 0), 0);
                return {
                    key: `color_scene_${bIdx}`,
                    color: b.color,
                    colorDesc: desc,
                    label: `🎨 Cena ${bIdx + 1} • ${desc.name}`,
                    badge: `${b.items.length} ${b.items.length === 1 ? 'plano' : 'planos'}`,
                    durationText: dur > 0 ? formatShortDuration(dur) : null,
                    items: b.items.map(it => it.item)
                };
            });
        } else if (groupingMode === "color_palette_global") {
            const allVideos = STATE.allVideos || [];
            const allPhotos = STATE.allPhotos || [];
            const extractor = this.colorExtractor || window.libraryScrollIndex?.colorExtractor;
            const itemsWithColors = sortedItems.map((item, idx) => {
                let col = "#64748b";
                if (extractor) {
                    col = (item._mediaKind === "photo" || item.duration === undefined)
                        ? extractor.getPhotoColor(item)
                        : extractor.getVideoColor(item);
                }
                return { index: idx, item, color: col || "#64748b" };
            });

            // Agrupa por Família Cromática Cinematográfica única (evita fragmentações e botões duplicados)
            const familyMap = new Map();
            for (const entry of itemsWithColors) {
                const desc = getColorDescriptor(entry.color);
                const famKey = desc.family || "neutral";
                if (!familyMap.has(famKey)) {
                    familyMap.set(famKey, {
                        family: famKey,
                        name: desc.name,
                        colorDesc: desc,
                        colors: [],
                        items: []
                    });
                }
                const fam = familyMap.get(famKey);
                fam.colors.push(entry.color);
                fam.items.push(entry.item);
            }

            // Ordena os grupos pela quantidade de mídias decrescente
            const sortedFamilies = Array.from(familyMap.values()).sort((a, b) => b.items.length - a.items.length);

            groups = sortedFamilies.map((fam, fIdx) => {
                // Encontra a cor mais saturada ou representativa da família
                let repColor = fam.colors[0] || "#64748b";
                let maxSat = -1;
                for (const c of fam.colors) {
                    const [r, g, b] = hexToRgb(c);
                    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
                    const sat = mx > 0 ? (mx - mn) / mx : 0;
                    if (sat > maxSat) {
                        maxSat = sat;
                        repColor = c;
                    }
                }

                const dur = fam.items.reduce((acc, it) => acc + (it.duration || 0), 0);
                return {
                    key: `palette_fam_${fam.family}`,
                    color: repColor,
                    colorDesc: fam.colorDesc,
                    label: `🌈 Paleta • ${fam.name}`,
                    badge: `${fam.items.length} ${fam.items.length === 1 ? 'plano' : 'planos'}`,
                    durationText: dur > 0 ? formatShortDuration(dur) : null,
                    items: fam.items
                };
            });
        } else if (groupingMode === "shot_scale") {
            const SHOT_LABELS = {
                "close": "👤 Close-up",
                "plano_medio": "🧍 Plano Médio",
                "plano_americano": "🎬 Plano Americano",
                "plano_geral": "🏞️ Plano Geral",
                "detalhe": "🔍 Detalhe",
                "aereo": "🦅 Aéreo / Plongée",
                "outros": "🎞️ Geral / Variados"
            };
            const scaleOrder = ["close", "plano_medio", "plano_americano", "plano_geral", "detalhe", "aereo", "outros"];
            const scaleMap = new Map();
            scaleOrder.forEach(sc => scaleMap.set(sc, { key: `scale_${sc}`, label: SHOT_LABELS[sc] || sc, items: [] }));
            for (const item of sortedItems) {
                const sc = getMediaShotScale(item);
                if (scaleMap.has(sc)) {
                    scaleMap.get(sc).items.push(item);
                } else {
                    scaleMap.get("outros").items.push(item);
                }
            }
            groups = Array.from(scaleMap.values()).filter(g => g.items.length > 0);
        } else if (groupingMode === "speakers") {
            const spkMap = new Map();
            for (const item of sortedItems) {
                const spk = getMediaSpeaker(item);
                if (!spkMap.has(spk)) {
                    spkMap.set(spk, { key: `spk_${spk}`, label: `🎙️ ${spk}`, items: [] });
                }
                spkMap.get(spk).items.push(item);
            }
            groups = Array.from(spkMap.values()).sort((a, b) => b.items.length - a.items.length);
        } else if (groupingMode === "smart_bins") {
            loadManualSmartBinsState(getActiveProjectId());
            const binMap = new Map();
            SMART_BINS_TAXONOMY.forEach(bin => {
                binMap.set(bin.id, { key: bin.id, label: bin.label, items: [] });
            });
            const generatorItems = [];
            for (const item of sortedItems) {
                if (item.kind === "color_matte" || item.is_matte || item.type === "color_matte") {
                    generatorItems.push(item);
                    continue;
                }
                const bId = getMediaSmartBin(item);
                if (!binMap.has(bId)) {
                    binMap.set(bId, { key: bId, label: `📁 ${bId}`, items: [] });
                }
                binMap.get(bId).items.push(item);
            }
            // Exibe os núcleos que contêm itens na ordem natural da taxonomia
            groups = Array.from(binMap.values()).filter(g => g.items.length > 0);
            if (generatorItems.length > 0) {
                groups.push({ key: "generators", label: "📁 Geradores", items: generatorItems });
            }
        } else if (groupingMode === "keyword") {
            const kwMap = new Map();
            for (const item of sortedItems) {
                const kw = getMediaKeyword(item) || "Outros";
                if (!kwMap.has(kw)) {
                    kwMap.set(kw, { key: `kw_${kw}`, rawKeyword: kw, label: `🏷️ ${kw}`, items: [] });
                }
                kwMap.get(kw).items.push(item);
            }

            const dedicated = [];
            const otherItems = [];
            for (const g of kwMap.values()) {
                if (g.items.length >= 3) {
                    dedicated.push(g);
                } else {
                    otherItems.push(...g.items);
                }
            }

            // Ordena os grupos dedicados conforme a direção de ordenação
            if (sortBy === "keyword_desc" || sortBy === "name_desc") {
                dedicated.sort((a, b) => b.rawKeyword.localeCompare(a.rawKeyword, undefined, { numeric: true, sensitivity: "base" }));
            } else {
                dedicated.sort((a, b) => a.rawKeyword.localeCompare(b.rawKeyword, undefined, { numeric: true, sensitivity: "base" }));
            }

            if (otherItems.length > 0) {
                // Reordena os itens consolidados de "Outros Assuntos" pelo critério ativo
                otherItems.sort((a, b) => compareMediaItems(a, b, sortBy));
                dedicated.push({ key: "kw_other", label: "🏷️ Outros Assuntos", items: otherItems });
            }
            groups = dedicated;
        } else if (groupingMode === "date") {
            const dateMap = new Map();
            for (const item of sortedItems) {
                const rawDate = item.recorded_at || item.created_at;
                let dateKey = "sem_data";
                let dateLabel = "📅 Sem Data de Gravação";
                let dateOrder = 0;
                if (rawDate) {
                    try {
                        const d = new Date(rawDate);
                        if (!isNaN(d.getTime())) {
                            const y = d.getFullYear();
                            const m = String(d.getMonth() + 1).padStart(2, '0');
                            const day = String(d.getDate()).padStart(2, '0');
                            dateKey = `${y}-${m}-${day}`;
                            dateOrder = d.getTime();
                            
                            const weekday = d.toLocaleDateString("pt-BR", { weekday: "long" });
                            const dayMonth = d.toLocaleDateString("pt-BR", { day: "numeric", month: "long", year: "numeric" });
                            dateLabel = `📅 ${weekday.charAt(0).toUpperCase() + weekday.slice(1)}, ${dayMonth}`;
                        }
                    } catch (e) {}
                }
                if (!dateMap.has(dateKey)) {
                    dateMap.set(dateKey, { key: dateKey, label: dateLabel, order: dateOrder, items: [] });
                }
                dateMap.get(dateKey).items.push(item);
            }
            // Ordena os grupos: se date_asc, mais antigos primeiro; caso contrário, mais recentes no topo
            if (sortBy === "date_asc") {
                groups = Array.from(dateMap.values()).sort((a, b) => a.order - b.order);
            } else {
                groups = Array.from(dateMap.values()).sort((a, b) => b.order - a.order);
            }
        } else if (groupingMode === "folder") {
            const folderMap = new Map();
            for (const item of sortedItems) {
                const fPath = getItemVirtualFolder(item) || "root";
                const cleanName = fPath === "root" ? "Raiz da Biblioteca" : fPath.replace(/^root\/?/, "");
                if (!folderMap.has(fPath)) {
                    folderMap.set(fPath, { key: fPath, label: `📁 ${cleanName}`, items: [] });
                }
                folderMap.get(fPath).items.push(item);
            }
            if (sortBy === "name_desc") {
                groups = Array.from(folderMap.values()).sort((a, b) => b.label.localeCompare(a.label, undefined, { numeric: true, sensitivity: "base" }));
            } else {
                groups = Array.from(folderMap.values()).sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: "base" }));
            }
        } else {
            // Sem agrupamento (Contínuo)
            groups = [{ key: "all", label: null, items: sortedItems }];
        }

        const fragment = document.createDocumentFragment();

        groups.forEach(group => {
            const blockDiv = document.createElement("div");
            blockDiv.className = "gallery-block";
            blockDiv.dataset.groupKey = group.key;

            if (group.label) {
                const header = document.createElement("div");
                header.className = "gallery-sticky-header" + (group.color ? " scene-decoupage-header" : "");
                if (group.color) {
                    header.style.setProperty("--scene-color", group.color);
                }

                let swatchHtml = "";
                if (group.color) {
                    swatchHtml = `<span class="scene-color-swatch-badge" style="background-color: ${group.color};"></span>`;
                }

                let globalColorActionHtml = "";
                if (group.color) {
                    globalColorActionHtml = `
                        <button class="scene-header-btn btn-filter-color-global" data-tooltip="Buscar todos os planos desta cor no projeto todo (Alt+Clique)">
                            <i class="fa-solid fa-palette"></i>
                        </button>
                    `;
                }

                const selectAllActionHtml = `
                    <button class="scene-header-btn btn-select-scene-clips" data-tooltip="Selecionar todos os ${group.items.length} planos deste grupo">
                        <i class="fa-solid fa-check-double"></i>
                    </button>
                `;

                header.innerHTML = `
                    <div class="gallery-header-title" style="display: flex; align-items: center;">
                        ${swatchHtml}<span>${escapeHtml(group.label)}</span>
                    </div>
                    <div class="gallery-header-meta" style="display: flex; align-items: center; gap: 8px;">
                        <span>${group.items.length} ${group.items.length === 1 ? 'mídia' : 'mídias'}${group.durationText ? ' • ' + group.durationText : ''}</span>
                        <div class="scene-header-actions">
                            ${globalColorActionHtml}
                            ${selectAllActionHtml}
                        </div>
                    </div>
                `;

                // Configura ações nos botões do cabeçalho
                const btnSelect = header.querySelector(".btn-select-scene-clips");
                if (btnSelect) {
                    btnSelect.addEventListener("click", (e) => {
                        e.stopPropagation();
                        e.preventDefault();
                        const cards = blockDiv.querySelectorAll(".gallery-item, .media-card");
                        let newlySelected = 0;
                        cards.forEach(card => {
                            card.classList.toggle("active");
                            if (card.classList.contains("active")) newlySelected++;
                        });
                        if (typeof window.showToast === "function") {
                            window.showToast(`${newlySelected || group.items.length} planos selecionados!`, "info");
                        }
                    });
                }

                const btnGlobalColor = header.querySelector(".btn-filter-color-global");
                if (btnGlobalColor && group.color) {
                    btnGlobalColor.addEventListener("click", (e) => {
                        e.stopPropagation();
                        e.preventDefault();
                        if (window.libraryInstance && typeof window.libraryInstance.filterByGlobalPalette === "function") {
                            window.libraryInstance.filterByGlobalPalette(group.color);
                        }
                    });
                }

                // Drag & Drop no cabeçalho: permite arrastar a cena ou grupo inteiro para a timeline
                header.draggable = true;
                header.addEventListener("dragstart", (e) => {
                    if (group.items.length > 0) {
                        const firstItem = group.items[0];
                        const isVideo = firstItem._mediaKind === "video" || (firstItem.duration !== undefined);
                        const payload = {
                            type: isVideo ? "video" : "photo",
                            id: firstItem.parent_video_id || firstItem.id,
                            name: group.label,
                            is_batch: true,
                            batch_count: group.items.length,
                            items: group.items.map(it => ({
                                type: (it._mediaKind === "video" || it.duration !== undefined) ? "video" : "photo",
                                id: it.parent_video_id || it.id,
                                duration: it.duration || 5.0,
                                in: it.in || 0,
                                out: it.out || (it.duration || 5.0)
                            }))
                        };
                        STATE.activeDragMedia = payload;
                        e.dataTransfer.setData("application/x-capiau-media", JSON.stringify(payload));
                        e.dataTransfer.setData("application/x-capiau-media-batch", JSON.stringify(payload));
                        e.dataTransfer.effectAllowed = "copy";
                    }
                });

                // Drag & Drop de itens para dentro do bloco quando em modo smart_bins
                if (groupingMode === "smart_bins") {
                    header.addEventListener("dragover", (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        e.dataTransfer.dropEffect = "copy";
                        header.classList.add("smart-bin-drop-target");
                    });
                    header.addEventListener("dragleave", (e) => {
                        header.classList.remove("smart-bin-drop-target");
                    });
                    header.addEventListener("drop", (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        header.classList.remove("smart-bin-drop-target");
                        const dataCapiau = e.dataTransfer.getData("application/x-capiau-media");
                        if (dataCapiau) {
                            try {
                                const parsed = JSON.parse(dataCapiau);
                                if (parsed && parsed.id) {
                                    const list = parsed.type === "photo" ? (STATE.allPhotos || []) : (STATE.allVideos || []);
                                    const item = list.find(m => m.id === parsed.id) || parsed;
                                    setMediaManualSmartBin(item, group.key);
                                    if (window.libraryInstance) {
                                        window.libraryInstance.scheduleRenderMedia({ preserveScroll: true });
                                    }
                                    if (typeof window.showToast === "function") {
                                        window.showToast(`Mídia movida para "${group.label}"!`, "success");
                                    }
                                }
                            } catch (err) {}
                        }
                    });
                }
                
                // Duplo clique colapsa/expande o bloco (Seção VIII Design System)
                header.addEventListener("dblclick", (e) => {
                    if (e.target.closest("button, .scene-header-btn, input")) return;
                    e.preventDefault();
                    window.getSelection()?.removeAllRanges();
                    const mosaic = blockDiv.querySelector(".gallery-block-mosaic");
                    if (mosaic) {
                        const isHidden = mosaic.style.display === "none";
                        mosaic.style.display = isHidden ? "flex" : "none";
                        header.style.opacity = isHidden ? "1" : "0.6";
                    }
                });
                
                header.addEventListener("click", (e) => {
                    if (e.target.closest("button, .scene-header-btn, input")) return;
                    const mosaic = blockDiv.querySelector(".gallery-block-mosaic");
                    if (mosaic) {
                        const isHidden = mosaic.style.display === "none";
                        mosaic.style.display = isHidden ? "flex" : "none";
                        header.style.opacity = isHidden ? "1" : "0.6";
                    }
                });

                blockDiv.appendChild(header);
            }

            const mosaicDiv = document.createElement("div");
            mosaicDiv.className = "gallery-block-mosaic";

            group.items.forEach(item => {
                const isVideo = item._mediaKind === "video" || (item.duration !== undefined);
                const rot = (item.rotation || 0) % 360;

                // Cálculo do Aspect Ratio nativo fiel
                let aspect = item._naturalAspect || (isVideo ? (16 / 9) : (4 / 3));
                if (!item._naturalAspect) {
                    if (item.width && item.height && Number(item.width) > 0 && Number(item.height) > 0) {
                        aspect = Number(item.width) / Number(item.height);
                    } else if (item.resolution && typeof item.resolution === "string" && item.resolution.includes("x")) {
                        const parts = item.resolution.split("x").map(Number);
                        if (parts[0] > 0 && parts[1] > 0) {
                            aspect = parts[0] / parts[1];
                        }
                    }
                }
                if (rot === 90 || rot === 270) {
                    aspect = 1 / aspect;
                }
                aspect = Math.max(0.45, Math.min(2.8, aspect));

                const itemEl = document.createElement("div");
                itemEl.className = "gallery-item" + (item.is_subclip ? " subclip-gallery-item" : "") + (rot ? ` rot-${rot}` : "");
                itemEl.style.setProperty("--aspect", aspect.toFixed(3));
                if (isVideo) {
                    itemEl.dataset.videoId = item.id;
                } else {
                    itemEl.dataset.photoId = item.id;
                }

                if (STATE.activeVideo && isVideo && STATE.activeVideo.id === item.id) itemEl.classList.add("active");
                if (STATE.activePhoto && !isVideo && STATE.activePhoto.id === item.id) itemEl.classList.add("active");

                const vVersion = item._thumbVersion || item.thumb_version || item.updated_at || "";
                const qs = vVersion ? `?v=${vVersion}` : "";
                const thumbVidId = item.parent_video_id || item.id;
                let defaultThumbSrc;
                if (isVideo) {
                    if (item.is_subclip && item.in !== undefined && item.in !== null) {
                        const startSec = Math.max(0, Number(item.in)).toFixed(1);
                        defaultThumbSrc = `/api/video/${thumbVidId}/thumbnail-at?time=${startSec}&quality=hq`;
                    } else {
                        defaultThumbSrc = `/api/video/${thumbVidId}/thumbnail${qs}`;
                    }
                } else {
                    defaultThumbSrc = `/api/photo/${item.id}/thumbnail`;
                }
                itemEl._defaultSrc = defaultThumbSrc;

                let badgeHtml = "";
                let crucialBadgeHtml = "";
                let scrubHtml = "";
                let keywordPillHtml = "";

                if (showKeywordPill) {
                    const itemKw = getMediaKeyword(item);
                    if (itemKw) {
                        keywordPillHtml = `<div class="gallery-keyword-pill" title="Assunto: ${escapeHtml(itemKw)}"><i class="fa-solid fa-tag"></i> <span>${escapeHtml(itemKw)}</span></div>`;
                    }
                }

                let subclipBadgeHtml = "";
                if (item.is_subclip) {
                    subclipBadgeHtml = `<div class="gallery-subclip-badge badge-subclip" style="position: absolute; top: 4px; left: 4px; background: rgba(168, 85, 247, 0.85); color: #fff; font-size: var(--fs-10); font-weight: 700; padding: var(--sp-2) var(--sp-6); border-radius: 4px; z-index: 4; display: flex; align-items: center; gap: var(--sp-4); backdrop-filter: blur(4px);"><i class="fa-solid fa-scissors"></i> SUB</div>`;
                }

                if (isVideo) {
                    const durStr = formatShortDuration(item.duration);
                    badgeHtml = `<div class="gallery-video-pill"><i class="fa-solid fa-play"></i> <span>${durStr}</span></div>`;
                    
                    const crucialCount = (item.crucial_moments && Array.isArray(item.crucial_moments)) ? item.crucial_moments.length : 0;
                    if (crucialCount > 0) {
                        crucialBadgeHtml = `<div class="gallery-crucial-badge" data-tooltip="${crucialCount} momento(s) crucial(is)"><i class="fa-solid fa-sparkles"></i> ${crucialCount}</div>`;
                    }

                    scrubHtml = `
                        <div class="gallery-scrub-track"><div class="gallery-scrub-bar"></div></div>
                        <div class="gallery-scrub-timecode">00:00</div>
                    `;
                }

                if (item.kind === "color_matte") {
                    itemEl.classList.add("library-card-matte");
                    itemEl.style.setProperty("--aspect", "1.778");
                    itemEl.innerHTML = `
                        <div class="gallery-thumb-img" style="background-color: ${item.color}; display: flex; align-items: center; justify-content: center; width: 100%; height: 100%; border-radius: 4px;">
                            <span class="matte-swatch-badge">${escapeHtml(item.color_name || 'Cor')}</span>
                            <span style="font-size: var(--fs-10); font-weight: 600; color: #fff; text-shadow: 0 1px 3px rgba(0,0,0,0.8);">${escapeHtml(item.name || item.color_name)}</span>
                        </div>
                        <button class="btn-delete-matte" data-matte-id="${item.id}" title="Excluir Cor Sólida">
                            <i class="fa-solid fa-trash"></i>
                        </button>
                    `;
                    const delBtn = itemEl.querySelector(".btn-delete-matte");
                    if (delBtn) {
                        delBtn.addEventListener("click", (e) => {
                            e.stopPropagation();
                            e.preventDefault();
                            deleteColorMatte(STATE.currentProjectId || getActiveProjectId(), item.id);
                        });
                    }
                } else {
                    itemEl.innerHTML = `
                        <img class="gallery-thumb-img" src="${defaultThumbSrc}" loading="lazy" decoding="async" alt="Thumb" onerror="this.onerror=null; if(this.src.includes('thumbnail-at')){ this.src='/api/video/${thumbVidId}/thumbnail${qs}'; } else { this.style.opacity='0.4'; }">
                        ${subclipBadgeHtml}
                        ${seloDaCopiaHtml(item, "gallery-copia-badge")}
                        ${keywordPillHtml}
                        ${badgeHtml}
                        ${crucialBadgeHtml}
                        ${scrubHtml}
                    `;
                }

                // Adaptação dinâmica imediata ao carregar a imagem real da mídia
                const thumbImg = itemEl.querySelector(".gallery-thumb-img");
                if (thumbImg && !item._naturalAspect) {
                    thumbImg.addEventListener("load", () => {
                        if (thumbImg.naturalWidth > 0 && thumbImg.naturalHeight > 0) {
                            const rawAspect = thumbImg.naturalWidth / thumbImg.naturalHeight;
                            item._naturalAspect = rawAspect;
                            let displayAspect = rawAspect;
                            if (rot === 90 || rot === 270) {
                                displayAspect = 1 / displayAspect;
                            }
                            displayAspect = Math.max(0.45, Math.min(2.8, displayAspect));
                            itemEl.style.setProperty("--aspect", displayAspect.toFixed(3));
                        }
                    }, { once: true });
                }

                // Conecta o controller de eventos avançados (hover play, Ctrl scrub, Alt momentos, Shift HUD)
                window._galleryController.attachItemListeners(itemEl, item);

                // Arraste para a timeline (Drag and drop)
                itemEl.draggable = true;
                itemEl.addEventListener("dragstart", (e) => {
                    window._galleryController.stopAllHover();
                    if (item.kind === "color_matte") {
                        const payload = {
                            type: "color_matte",
                            kind: "color_matte",
                            tipo: "cor",
                            id: item.id,
                            color: item.color,
                            color_name: item.color_name,
                            name: item.name,
                            duration: item.duration || 5.0,
                            duration_seconds: item.duration || 5.0,
                            duration_frames: item.duration_frames || 120,
                            blend_mode: item.blend_mode || item.blendMode || "normal",
                            virtual_folder: item.virtual_folder || "root/Geradores"
                        };
                        STATE.activeDragMedia = payload;
                        e.dataTransfer.setData("application/x-capiau-media", JSON.stringify(payload));
                        e.dataTransfer.effectAllowed = "copy";
                        return;
                    }
                    const friendlyTitle = getFriendlyTitle(item);
                    let inTime = 0.0;
                    let outTime = isVideo ? (item.duration || 5.0) : 5.0;
                    if (item.is_subclip) {
                        inTime = (item.in !== undefined && item.in !== null) ? Number(item.in) : 0.0;
                        outTime = (item.out !== undefined && item.out !== null) ? Number(item.out) : (item.duration || 5.0);
                    } else if (isVideo && STATE.activeVideo && STATE.activeVideo.id === item.id) {
                        if (STATE.markerIn !== null && STATE.markerIn !== undefined) inTime = STATE.markerIn;
                        if (STATE.markerOut !== null && STATE.markerOut !== undefined && STATE.markerOut > inTime) outTime = STATE.markerOut;
                    }
                    const effDur = Math.max(0.1, outTime - inTime);

                    STATE.activeDragMedia = {
                        type: isVideo ? "video" : "photo",
                        id: item.parent_video_id || item.id,
                        subclip_id: item.is_subclip ? item.id : null,
                        is_subclip: !!item.is_subclip,
                        parent_video_id: item.parent_video_id || null,
                        hard_boundaries: !!item.hard_boundaries,
                        title: friendlyTitle,
                        filename: item.filename,
                        duration: isVideo ? (item.duration || 5.0) : 5.0,
                        inTime: inTime,
                        outTime: outTime,
                        effectiveDuration: effDur,
                        video_type: item.video_type || null,
                        rotation: (item.rotation || 0) % 360
                    };

                    e.dataTransfer.setData("application/x-capiau-media", JSON.stringify({
                        type: isVideo ? "video" : "photo",
                        id: item.parent_video_id || item.id,
                        subclip_id: item.is_subclip ? item.id : null,
                        is_subclip: !!item.is_subclip,
                        parent_video_id: item.parent_video_id || null,
                        hard_boundaries: !!item.hard_boundaries,
                        name: friendlyTitle,
                        inTime: inTime,
                        outTime: outTime,
                        duration: effDur,
                        rotation: (item.rotation || 0) % 360
                    }));
                    e.dataTransfer.effectAllowed = "copy";
                });

                itemEl.addEventListener("dragend", () => {
                    STATE.activeDragMedia = null;
                    if (window.TIMELINE_INTERACTION?.renderer) {
                        window.TIMELINE_INTERACTION.renderer.dropIndicator = null;
                        window.TIMELINE_INTERACTION.renderer.activeSnapFrame = null;
                        window.TIMELINE_INTERACTION.renderer.requestRedraw();
                    }
                });

                // Clique simples seleciona a mídia
                itemEl.addEventListener("click", (e) => {
                    if (e.ctrlKey && e.shiftKey) return;
                    targetEl.querySelectorAll(".gallery-item.active").forEach(el => el.classList.remove("active"));
                    itemEl.classList.add("active");
                    if (isVideo) {
                        STATE.activeVideo = item;
                        window.activeFocusedPlayer = "source";
                    } else {
                        STATE.activePhoto = item;
                    }
                });

                // Duplo clique insere na timeline (com suporte a atalhos Shift, Ctrl, Alt)
                itemEl.addEventListener("dblclick", (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    window._galleryController.stopAllHover();

                    if (item.kind === "color_matte") {
                        if (window.TIMELINE_STATE && typeof window.TIMELINE_STATE.addColorMatteCut === "function") {
                            const dur = (item.duration && item.duration > 0) ? item.duration : 5.0;
                            window.TIMELINE_STATE.addColorMatteCut({
                                color: item.color || "#000000",
                                color_name: item.color_name || item.name || "Cor Sólida",
                                name: item.name || "Cor Sólida",
                                durationSec: dur,
                                track: "V1"
                            });
                        }
                        return;
                    }

                    let mode = "end";
                    if (e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
                        mode = "playhead";
                    } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
                        mode = "first_gap";
                    } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey) {
                        mode = "next_gap";
                    } else if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey) {
                        mode = "start";
                    } else if (e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
                        mode = "ripple";
                    } else if ((e.ctrlKey || e.metaKey) && e.altKey) {
                        mode = "overlay";
                    }

                    let inTime = 0.0;
                    let outTime = isVideo ? (item.duration || 5.0) : 5.0;
                    if (item.is_subclip) {
                        inTime = (item.in !== undefined && item.in !== null) ? Number(item.in) : 0.0;
                        outTime = (item.out !== undefined && item.out !== null) ? Number(item.out) : (item.duration || 5.0);
                    } else if (isVideo && STATE.activeVideo && STATE.activeVideo.id === item.id) {
                        if (STATE.markerIn !== null && STATE.markerIn !== undefined) inTime = STATE.markerIn;
                        if (STATE.markerOut !== null && STATE.markerOut !== undefined && STATE.markerOut > inTime) outTime = STATE.markerOut;
                    }

                    if (window.TIMELINE_STATE && typeof window.TIMELINE_STATE.insertMedia === "function") {
                        window.TIMELINE_STATE.insertMedia({
                            type: isVideo ? "video" : "photo",
                            id: item.parent_video_id || item.id,
                            is_subclip: !!item.is_subclip,
                            subclip_id: item.is_subclip ? item.id : null,
                            parent_video_id: item.parent_video_id || null,
                            name: getFriendlyTitle(item),
                            hard_boundaries: !!item.hard_boundaries,
                            inSec: inTime,
                            outSec: outTime,
                            mode: mode
                        });
                    }
                });

                // Clique com botão direito aciona menu de contexto
                itemEl.addEventListener("contextmenu", (e) => {
                    window._galleryController.stopAllHover();
                    showMediaContextMenu(e, item, isVideo ? "video" : "photo", itemEl);
                });

                mosaicDiv.appendChild(itemEl);
            });

            blockDiv.appendChild(mosaicDiv);
            fragment.appendChild(blockDiv);
        });

        targetEl.appendChild(fragment);

        this.renderDecoupageStrip(groups, groupingMode);

        if (window.libraryScrollIndex && typeof window.libraryScrollIndex.requestRibbonRedraw === "function") {
            window.libraryScrollIndex.requestRibbonRedraw();
        }
    }

    /**
     * Resolve a apresentação visual minimalista e escalonada de um chip de decupagem.
     * Diretriz fundamental: NUNCA exibir nomes de cores (apenas swatch puro ou número da contagem).
     */
    resolveChipPresentation(groupingMode, g, idx) {
        const count = g.items ? g.items.length : (g.count || 0);
        let shortLabel = "";
        let tierClass = "chip-compact";

        if (groupingMode === "color_palette_global") {
            // NUNCA exibir nome de cor: a cor do próprio chip já mostra o que é
            if (count <= 3) {
                tierClass = "chip-swatch-only";
                shortLabel = "";
            } else {
                tierClass = "chip-number-only";
                shortLabel = String(count);
            }
        } else if (groupingMode === "color_scenes") {
            // Cenas por cor: inserts rápidos como swatch, médias com número e grandes com contagem
            if (count <= 2) {
                tierClass = "chip-swatch-only";
                shortLabel = "";
            } else if (count <= 9) {
                tierClass = "chip-micro";
                shortLabel = String(idx + 1);
            } else {
                tierClass = "chip-compact";
                shortLabel = `${idx + 1} • ${count}`;
            }
        } else if (groupingMode === "shot_scale") {
            // Códigos cinematográficos clássicos de NLE (CU, PM, PA, PG, DET, AER, VAR)
            const SCALE_SHORT = {
                "scale_close": "CU",
                "scale_plano_medio": "PM",
                "scale_plano_americano": "PA",
                "scale_plano_geral": "PG",
                "scale_detalhe": "DET",
                "scale_aereo": "AER",
                "scale_outros": "VAR"
            };
            const code = SCALE_SHORT[g.key] || g.key.replace("scale_", "").slice(0, 3).toUpperCase();
            tierClass = count <= 1 ? "chip-micro" : "chip-compact";
            shortLabel = `${code} ${count}`;
        } else if (groupingMode === "speakers") {
            // Primeiro nome + contagem
            const raw = g.label.replace(/^[^\w\s]+\s*/, "").trim();
            const firstName = raw.split(" ")[0].trim();
            tierClass = count <= 1 ? "chip-micro" : "chip-compact";
            shortLabel = count <= 1 ? `${firstName.slice(0, 4)} 1` : `${firstName} ${count}`;
        } else if (groupingMode === "date") {
            // Dia e mês abreviado (ex: 24 Out 15)
            const parts = g.label.replace(/^📅\s*/, "").split(",");
            const dateText = (parts[1] || parts[0] || "").trim();
            const match = dateText.match(/(\d+)\s+de\s+([A-Za-zç]+)/i);
            const shortDate = match ? `${match[1]} ${match[2].slice(0, 3)}` : dateText.slice(0, 8).trim();
            tierClass = "chip-compact";
            shortLabel = `${shortDate} ${count}`;
        } else if (groupingMode === "smart_bins") {
            // Taxonomia concisa de 1 palavra
            const SMART_BIN_SHORT = {
                "Entrevistas & Depoimentos": "Entrev.",
                "Elenco & Personagens": "Elenco",
                "Ação, Dublês & Efeitos": "Ação",
                "Câmera, Enquadramento & Planos": "Câmera",
                "Iluminação, Luz & Cores": "Luz",
                "Direção, Marcação & Ensaios": "Direção",
                "Trilha Sonora & Áudio": "Áudio",
                "Set de Filmagem & Bastidores": "Set",
                "Cenas & Bastidores": "Bastid."
            };
            let shortName = null;
            for (const [full, s] of Object.entries(SMART_BIN_SHORT)) {
                if (g.label.includes(full)) { shortName = s; break; }
            }
            if (!shortName) {
                shortName = g.label.replace(/^[^\w\s]+\s*/, "").split(" ")[0].trim().slice(0, 7);
            }
            tierClass = "chip-compact";
            shortLabel = `${shortName} ${count}`;
        } else {
            const clean = g.label.replace(/^[^\w\s]+\s*/, "").trim().slice(0, 7);
            tierClass = "chip-compact";
            shortLabel = `${clean} ${count}`;
        }

        return { shortLabel, tierClass };
    }

    /**
     * Renderiza e sincroniza a Barra Superior de Decupagem Visual (Chips de Cenas, Escalas ou Falantes).
     */
    /**
     * Troca o agrupamento da galeria (Datas, Cenas, Falantes...). Usado pelo menu da régua de
     * decupagem e pelo menu do botão da barra de visualização (que funciona com a régua recolhida).
     */
    applyGroupingMode(targetGrouping) {
        if (!targetGrouping) return;
        localStorage.setItem("gallery-pref-grouping", targetGrouping);
        if (typeof window.syncActiveGroupingUI === "function") {
            window.syncActiveGroupingUI(targetGrouping);
        }
        getAllLibraryDocuments().forEach(d => {
            const sel = d.getElementById("sel-gallery-grouping");
            if (sel) sel.value = targetGrouping;
        });
        this.clearDecoupageFilter();
        if (typeof window._setViewMode === "function") {
            window._setViewMode("scenes");
        } else {
            this.scheduleRenderMedia({ preserveScroll: false });
        }
    }

    renderDecoupageStrip(groups, groupingMode) {
        const savedViewMode = localStorage.getItem("lib-pref-view-mode") || "gallery";

        getAllLibraryDocuments().forEach(doc => {
            const stripEl = doc.getElementById("library-decoupage-strip");
            if (!stripEl) return;

            const isStripPrefVisible = (typeof localStorage !== "undefined" && localStorage.getItem("library-decoupage-strip-visible") === "false") ? false : true;
            const toggleBtn = doc.getElementById("btn-toggle-decoupage-strip");
            if (toggleBtn) toggleBtn.classList.toggle("active", isStripPrefVisible);

            if (!isStripPrefVisible || savedViewMode !== "gallery" || !groups || groups.length === 0 || (groups.length === 1 && !groups[0].label)) {
                stripEl.style.display = "none";
                return;
            }

            stripEl.style.display = "flex";
            const track = stripEl.querySelector("#decoupage-strip-track");
            const clearBtn = stripEl.querySelector("#btn-clear-decoupage-filter");
            const modeTrigger = stripEl.querySelector("#btn-decoupage-mode-trigger");
            const modeIcon = stripEl.querySelector("#decoupage-mode-icon");
            const modeText = stripEl.querySelector("#decoupage-mode-text");
            const dropdown = stripEl.querySelector("#decoupage-mode-dropdown");
            const btnLeft = stripEl.querySelector("#btn-track-scroll-left");
            const btnRight = stripEl.querySelector("#btn-track-scroll-right");
            const btnWrap = stripEl.querySelector("#btn-decoupage-wrap-toggle");
            const btnHide = stripEl.querySelector("#btn-hide-decoupage-strip");
            if (!track) return;

            // Sincroniza badge de modo e toolbar
            if (typeof window.syncActiveGroupingUI === "function") {
                window.syncActiveGroupingUI(groupingMode);
            }

            const modeLabels = {
                "color_scenes": { text: "Cenas", icon: "fa-palette", color: "#06b6d4" },
                "color_palette_global": { text: "Paletas", icon: "fa-droplet", color: "#ec4899" },
                "shot_scale": { text: "Escalas", icon: "fa-expand", color: "#f59e0b" },
                "speakers": { text: "Falantes", icon: "fa-microphone-lines", color: "#8b5cf6" },
                "date": { text: "Datas", icon: "fa-calendar-days", color: "#10b981" },
                "smart_bins": { text: "Smart Bins", icon: "fa-wand-magic-sparkles", color: "#c084fc" },
                "keyword": { text: "Assuntos", icon: "fa-tags", color: "#38bdf8" }
            };
            const currentModeInfo = modeLabels[groupingMode] || { text: "Grupos", icon: "fa-layer-group", color: "#94a3b8" };
            if (modeText) modeText.textContent = currentModeInfo.text;
            if (modeIcon) {
                modeIcon.className = `fa-solid ${currentModeInfo.icon}`;
                modeIcon.style.color = currentModeInfo.color;
            }

            // Click listener do trigger de modo
            if (modeTrigger && !modeTrigger._hasBoundClick) {
                modeTrigger._hasBoundClick = true;
                modeTrigger.addEventListener("click", (e) => {
                    e.stopPropagation();
                    if (dropdown) dropdown.classList.toggle("show");
                });
            }

            // Click listener das opções do menu
            if (dropdown && !dropdown._hasBoundOptions) {
                dropdown._hasBoundOptions = true;
                dropdown.querySelectorAll(".decoupage-mode-option").forEach(opt => {
                    opt.addEventListener("click", (e) => {
                        e.stopPropagation();
                        dropdown.classList.remove("show");
                        this.applyGroupingMode(opt.dataset.grouping);
                    });
                });
            }

            if (dropdown) {
                dropdown.querySelectorAll(".decoupage-mode-option").forEach(opt => {
                    if (opt.dataset.grouping === groupingMode) opt.classList.add("active");
                    else opt.classList.remove("active");
                });
            }

            // Botão de alternância de linhas (Wrap Toggle: ver todos os chips vs barra única)
            const isExpandedPref = (typeof localStorage !== "undefined" && localStorage.getItem("library-decoupage-strip-expanded") === "true");
            stripEl.classList.toggle("is-expanded", isExpandedPref);
            if (btnWrap) {
                btnWrap.innerHTML = `<i class="fa-solid ${isExpandedPref ? 'fa-chevron-up' : 'fa-chevron-down'}"></i>`;
                btnWrap.setAttribute("data-tooltip", isExpandedPref ? "Recolher régua para uma linha" : "Expandir em múltiplas linhas / Ver todos os chips");
                if (!btnWrap._hasBoundClick) {
                    btnWrap._hasBoundClick = true;
                    btnWrap.addEventListener("click", (e) => {
                        e.stopPropagation();
                        const nowExpanded = !stripEl.classList.contains("is-expanded");
                        getAllLibraryDocuments().forEach(d => {
                            const s = d.getElementById("library-decoupage-strip");
                            const b = d.getElementById("btn-decoupage-wrap-toggle");
                            if (s) s.classList.toggle("is-expanded", nowExpanded);
                            if (b) {
                                b.innerHTML = `<i class="fa-solid ${nowExpanded ? 'fa-chevron-up' : 'fa-chevron-down'}"></i>`;
                                b.setAttribute("data-tooltip", nowExpanded ? "Recolher régua para uma linha" : "Expandir em múltiplas linhas / Ver todos os chips");
                            }
                        });
                        localStorage.setItem("library-decoupage-strip-expanded", nowExpanded ? "true" : "false");
                    });
                }
            }

            // Botões de rolagem horizontal e suporte a roda do mouse na régua
            if (btnLeft && !btnLeft._hasBoundScroll) {
                btnLeft._hasBoundScroll = true;
                btnLeft.addEventListener("click", (e) => {
                    e.stopPropagation();
                    track.scrollBy({ left: -160, behavior: "smooth" });
                });
            }
            if (btnRight && !btnRight._hasBoundScroll) {
                btnRight._hasBoundScroll = true;
                btnRight.addEventListener("click", (e) => {
                    e.stopPropagation();
                    track.scrollBy({ left: 160, behavior: "smooth" });
                });
            }
            if (!track._hasBoundWheel) {
                track._hasBoundWheel = true;
                track.addEventListener("wheel", (e) => {
                    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
                        e.preventDefault();
                        track.scrollLeft += e.deltaY;
                    }
                }, { passive: false });
            }

            // Botão de ocultar a régua de decupagem
            if (btnHide && !btnHide._hasBoundClick) {
                btnHide._hasBoundClick = true;
                btnHide.addEventListener("click", (e) => {
                    e.stopPropagation();
                    localStorage.setItem("library-decoupage-strip-visible", "false");
                    getAllLibraryDocuments().forEach(d => {
                        const s = d.getElementById("library-decoupage-strip");
                        if (s) s.style.display = "none";
                        const b = d.getElementById("btn-toggle-decoupage-strip");
                        if (b) b.classList.remove("active");
                    });
                });
            }

            track.innerHTML = "";
            const activeFilterKey = this._activeDecoupageFilterKey || null;

            if (clearBtn) {
                clearBtn.style.display = activeFilterKey ? "flex" : "none";
                if (!clearBtn._hasBoundClick) {
                    clearBtn._hasBoundClick = true;
                    clearBtn.addEventListener("click", () => {
                        this.clearDecoupageFilter();
                    });
                }
            }

            groups.forEach((g, idx) => {
                const count = g.items.length;
                const { shortLabel, tierClass } = this.resolveChipPresentation(groupingMode, g, idx);

                const seg = doc.createElement("div");
                seg.className = `decoupage-strip-segment ${tierClass}${activeFilterKey === g.key ? " active" : ""}`;
                seg.dataset.groupKey = g.key;

                let bgColor = g.color;
                if (!bgColor) {
                    if (groupingMode === "date") {
                        const dateColors = ["#3b82f6", "#06b6d4", "#10b981", "#8b5cf6", "#f59e0b", "#ec4899"];
                        bgColor = dateColors[idx % dateColors.length];
                    } else if (groupingMode === "shot_scale") {
                        const scaleColors = {
                            "scale_close": "#f43f5e",
                            "scale_plano_medio": "#f59e0b",
                            "scale_plano_americano": "#8b5cf6",
                            "scale_plano_geral": "#06b6d4",
                            "scale_detalhe": "#ec4899",
                            "scale_aereo": "#10b981",
                            "scale_outros": "#64748b"
                        };
                        bgColor = scaleColors[g.key] || "#64748b";
                    } else if (groupingMode === "speakers") {
                        const spkColors = ["#8b5cf6", "#06b6d4", "#10b981", "#f59e0b", "#ec4899", "#3b82f6"];
                        bgColor = spkColors[idx % spkColors.length];
                    } else {
                        bgColor = "#8b5cf6";
                    }
                }

                seg.style.backgroundColor = bgColor;
                const boostedRgb = window.hexToRgb ? window.hexToRgb(bgColor) : [6, 182, 212];
                seg.style.boxShadow = `0 0 4px rgba(${boostedRgb.join(",")}, 0.35)`;

                seg.setAttribute("data-tooltip", `${g.label} • ${g.items.length} ${g.items.length === 1 ? 'mídia' : 'mídias'} (Clique: Rolar | Alt+Clique: Filtrar)`);
                if (tierClass === "chip-swatch-only") {
                    seg.innerHTML = "";
                } else {
                    seg.innerHTML = `<span class="segment-label">${escapeHtml(shortLabel)}</span>`;
                }

                seg.addEventListener("click", (e) => {
                    e.preventDefault();
                    e.stopPropagation();

                    if (e.altKey) {
                        this.applyDecoupageExclusiveFilter(g.key, g.label);
                    } else {
                        if (this._activeDecoupageFilterKey) {
                            this.clearDecoupageFilter();
                        }
                        this.scrollToDecoupageGroup(g.key, g.color || bgColor);
                    }
                });

                track.appendChild(seg);
            });
        });
    }

    scrollToDecoupageGroup(groupKey, highlightColor = null) {
        getAllLibraryDocuments().forEach(doc => {
            const block = doc.querySelector(`.gallery-block[data-group-key="${groupKey}"]`);
            const container = doc.querySelector("#sidebar-left .sidebar-content.scrollable") || (block ? block.closest(".scrollable") : null);
            if (block && container) {
                const containerRect = container.getBoundingClientRect();
                const blockRect = block.getBoundingClientRect();
                const targetScrollTop = container.scrollTop + (blockRect.top - containerRect.top);
                const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
                const finalScrollTop = Math.max(0, Math.min(maxScroll, targetScrollTop));

                container.scrollTo({ top: finalScrollTop, behavior: "smooth" });

                if (window.libraryScrollIndex && typeof window.libraryScrollIndex.updateCursorPosition === "function") {
                    window.libraryScrollIndex.updateCursorPosition();
                }

                const cards = block.querySelectorAll(".gallery-item, .media-card");
                const count = Math.min(cards.length, 24);
                for (let i = 0; i < count; i++) {
                    applyRevealPulse(cards[i], highlightColor);
                }
            }
        });
    }

    applyDecoupageExclusiveFilter(groupKey, label) {
        this._activeDecoupageFilterKey = groupKey;
        getAllLibraryDocuments().forEach(doc => {
            const clearBtn = doc.getElementById("btn-clear-decoupage-filter");
            if (clearBtn) {
                clearBtn.style.display = "flex";
                const lbl = clearBtn.querySelector(".clear-filter-label");
                if (lbl) lbl.textContent = `Todas`;
                clearBtn.setAttribute("data-tooltip", `Exibindo apenas "${label}". Clique ou pressione Esc para voltar a ver todas.`);
            }

            const segments = doc.querySelectorAll(".decoupage-strip-segment");
            segments.forEach(s => {
                if (s.dataset.groupKey === groupKey) {
                    s.classList.add("active");
                } else {
                    s.classList.remove("active");
                }
            });

            const blocks = doc.querySelectorAll(".gallery-block");
            blocks.forEach(b => {
                if (b.dataset.groupKey === groupKey) {
                    b.style.display = "";
                    const cards = b.querySelectorAll(".gallery-item, .media-card");
                    cards.forEach(c => c.style.display = "");
                } else {
                    b.style.display = "none";
                }
            });
        });

        if (typeof window.showToast === "function") {
            window.showToast(`Filtro exclusivo: ${label}`, "info");
        }
    }

    clearDecoupageFilter() {
        this._activeDecoupageFilterKey = null;
        getAllLibraryDocuments().forEach(doc => {
            const clearBtn = doc.getElementById("btn-clear-decoupage-filter");
            if (clearBtn) clearBtn.style.display = "none";

            const segments = doc.querySelectorAll(".decoupage-strip-segment");
            segments.forEach(s => s.classList.remove("active"));

            const blocks = doc.querySelectorAll(".gallery-block");
            blocks.forEach(b => {
                b.style.display = "";
                const cards = b.querySelectorAll(".gallery-item, .media-card");
                cards.forEach(c => c.style.display = "");
            });
        });

        if (typeof window.showToast === "function") {
            window.showToast("Exibindo todas as mídias da biblioteca", "info");
        }
    }

    filterByGlobalPalette(targetColor) {
        if (!targetColor) return;
        const desc = getColorDescriptor(targetColor);
        const extractor = this.colorExtractor || window.libraryScrollIndex?.colorExtractor;
        const allVideos = STATE.allVideos || [];
        const allPhotos = STATE.allPhotos || [];
        this._activeDecoupageFilterKey = `color_${targetColor}`;

        getAllLibraryDocuments().forEach(doc => {
            const stripEl = doc.getElementById("library-decoupage-strip");
            if (stripEl) stripEl.style.display = "flex";
            const clearBtn = doc.getElementById("btn-clear-decoupage-filter");
            if (clearBtn) {
                clearBtn.style.display = "flex";
                const lbl = clearBtn.querySelector(".clear-filter-label");
                if (lbl) lbl.textContent = `Todas`;
            }

            const segments = doc.querySelectorAll(".decoupage-strip-segment");
            segments.forEach(s => s.classList.remove("active"));

            let totalMatches = 0;
            const blocks = doc.querySelectorAll(".gallery-block");
            blocks.forEach(b => {
                let blockHasMatch = false;
                const items = b.querySelectorAll(".gallery-item, .media-card");
                items.forEach(item => {
                    const itemColor = extractor ? extractor.getColor(item, allVideos, allPhotos) : null;
                    if (itemColor && colorDistance(itemColor, targetColor) <= 52) {
                        item.style.display = "";
                        applyRevealPulse(item, targetColor);
                        blockHasMatch = true;
                        totalMatches++;
                    } else {
                        item.style.display = "none";
                    }
                });
                b.style.display = blockHasMatch ? "" : "none";
            });

            if (clearBtn) {
                clearBtn.setAttribute("data-tooltip", `Exibindo ${totalMatches} planos com paleta ${desc.name}. Clique ou pressione Esc para voltar.`);
            }
        });

        if (typeof window.showToast === "function") {
            window.showToast(`Paleta ${desc.name} filtrada (${targetColor}) em todo o acervo!`, "success");
        }
    }

    /**
     * Agenda um unico render por frame. Quase todos os call-sites emitem
     * "videosUpdated" e "photosUpdated" em sequencia; sem coalescencia isso
     * reconstruia a arvore inteira duas vezes seguidas.
     */
    scheduleRenderMedia(options = {}) {
        this._pendingRenderOptions = { ...(this._pendingRenderOptions || {}), ...options };
        if (this._renderScheduled) return;
        this._renderScheduled = true;
        // Microtask, nao requestAnimationFrame: rAF nao dispara com a janela
        // oculta/minimizada, o que deixaria a biblioteca em branco ate o foco voltar.
        Promise.resolve().then(() => {
            this._renderScheduled = false;
            const opts = this._pendingRenderOptions || {};
            this._pendingRenderOptions = null;
            try {
                this.renderMedia(opts);
            } catch (err) {
                console.error("[LibraryManager] Falha ao renderizar a biblioteca:", err);
            }
        });
    }

    renderVideos(videos, options = {}) {
        this.scheduleRenderMedia(options);
    }

    renderPhotos(photos, options = {}) {
        this.scheduleRenderMedia(options);
    }

    async runWatchScan() {
        try {
            await CapIAuAPI.request(`/api/project/${STATE.currentProjectId}/scan-watch`, { method: "POST" });
            alert("Varredura da pasta watch/ iniciada em background.");
            this.reloadData();
        } catch (err) {
            alert("Erro ao iniciar varredura: " + err.message);
        }
    }

    async runImportExternal() {
        showImportChoicesMenu(this.btnImportExternal || document.getElementById("btn-add-media"), "root");
    }

    async runOpenProxies() {
        try {
            await CapIAuAPI.request("/api/project/open-proxies-folder", { method: "POST" });
        } catch (err) {
            alert("Erro ao abrir pasta de proxies: " + err.message);
        }
    }

    async runRetryFailed() {
        try {
            await CapIAuAPI.request(`/api/project/${STATE.currentProjectId}/retry-failed`, { method: "POST" });
            alert("Reprocessamento de proxies e transcrições falhas reiniciado em background.");
            this.reloadData();
        } catch (err) {
            alert("Erro ao reiniciar falhas: " + err.message);
        }
    }

    /** CapIAuAPI.request lança o corpo cru; no FastAPI ele vem como {"detail": ...}. */
    extrairMensagemErro(err) {
        const bruto = (err && err.message) || String(err);
        try {
            const corpo = JSON.parse(bruto);
            if (corpo && corpo.detail) return corpo.detail;
        } catch (_) { /* não era JSON: usa como veio */ }
        return bruto;
    }

    async triggerTranscribeAll() {
        // B3: lança o worker em processo separado em vez de rodar o lote dentro do
        // servidor. O lote interno sufocava o event loop e derrubava a interface
        // inteira; aqui a tela continua respondendo durante a rodada.
        //
        // Prévia antes de qualquer gasto: a fila do projeto inclui todo B-roll ainda
        // não transcrito e a conta passa fácil de US$ 4. Ninguém deve descobrir isso
        // depois de clicar.
        let previa;
        try {
            previa = await CapIAuAPI.launchTranscriptionWorker(STATE.currentProjectId, { dryRun: true });
        } catch (err) {
            const msg = this.extrairMensagemErro(err);
            if (window.showToast) window.showToast("Erro ao consultar a fila: " + msg, "error");
            else alert("Erro ao consultar a fila: " + msg);
            return;
        }

        if (!previa.count) {
            if (window.showToast) window.showToast("Nenhum clipe pendente de transcrição.", "info");
            else alert("Nenhum clipe pendente de transcrição.");
            return;
        }

        const aviso = `Transcrever ${previa.count} clipe(s) pendentes do projeto?\n\n` +
            `Duração: ${previa.horas} h de áudio\n` +
            `Custo estimado: US$ ${Number(previa.custo_estimado_usd).toFixed(2)} (${previa.nomes?.motor || previa.motor || "AssemblyAI"})\n\n` +
            (previa.nomes ? textoDosNomes(previa.nomes) + "\n\n" : "") +
            "A rodada acontece em um processo separado — a interface continua funcionando.\n\n" +
            "ATENÇÃO: a BUSCA SEMÂNTICA fica indisponível até o fim da rodada " +
            "(o banco vetorial é embutido e só aceita um processo por vez). " +
            "Ela volta sozinha quando o worker terminar.";
        const okTrans = await showConfirmModal({
            title: "Transcrição em Lote",
            message: aviso,
            confirmText: "Iniciar Transcrição",
            cancelText: "Cancelar",
            extraText: previa.nomes && !previa.nomes.no_projeto ? "Preparar nomes" : "",
            danger: false
        });
        if (okTrans === "extra") {
            abrirPreparoDeNomes({ rotulo: "Transcrever pendentes", acao: () => this.triggerTranscribeAll() });
            return;
        }
        if (!okTrans) return;

        try {
            const res = await CapIAuAPI.launchTranscriptionWorker(STATE.currentProjectId);

            if (!res.count) {
                if (window.showToast) window.showToast("Nenhum clipe pendente de transcrição.", "info");
                else alert("Nenhum clipe pendente de transcrição.");
                return;
            }

            if (window.logManager) {
                window.logManager.log(
                    "ASR",
                    `Worker de transcrição iniciado (PID ${res.pid}): ${res.count} clipe(s), ${res.horas} h de áudio. Log: ${res.log_stdout}`,
                    "ACTION"
                );
                window.logManager.log("ASR", "Busca semântica indisponível até o fim da rodada.", "WARN");
            }

            if (window.showToast) {
                window.showToast(`Transcrição iniciada: ${res.count} clipe(s), ${res.horas} h. A busca fica fora do ar até terminar.`, "success");
            } else {
                alert(res.message);
            }

            // O progresso do worker chega pela tela de Tarefas (arquivo espelho)
            if (window.panelsManager && window.panelsManager.refreshTasks) {
                window.panelsManager.refreshTasks();
            }
        } catch (err) {
            // 409 = já existe um worker rodando; a mensagem do servidor explica o que fazer
            const msg = this.extrairMensagemErro(err);
            if (window.logManager) {
                window.logManager.log("ASR", `Falha ao iniciar o worker de transcrição: ${msg}`, "ERROR");
            }
            if (window.showToast) window.showToast(msg, "error");
            else alert("Erro ao iniciar a transcrição: " + msg);
        }
    }

    async triggerGenerateWaveforms() {
        const btn = document.getElementById("btn-generate-waveforms");
        try {
            if (btn) {
                btn.disabled = true;
                btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> <span class="btn-text">Iniciando...</span>`;
            }
            STATE.emit("statusChanged", { text: "Iniciando extração de waveforms para o projeto...", active: true });
            
            const res = await CapIAuAPI.generateProjectWaveforms(STATE.currentProjectId || 1);
            
            const msg = res.message || "Extração de waveforms em lote iniciada em background.";
            STATE.emit("statusChanged", { text: msg, active: true });
            if (window.showToast) window.showToast(msg, "info");

            // Abre a gaveta de Tarefas se disponível (padrão de tarefas em lote)
            if (typeof window.openTasksDrawerAndSwitchTab === "function") {
                window.openTasksDrawerAndSwitchTab();
            }

            // Pré-carrega na memória e redesenha a timeline
            const { WaveformManager } = await import("./waveformManager.js");
            const { TIMELINE_STATE } = await import("./timelineState.js");
            WaveformManager.preloadForClips(TIMELINE_STATE.cuts);
            if (window.timelineRenderer) window.timelineRenderer.requestRedraw();
        } catch (err) {
            console.error("[Waveforms] Erro ao disparar lote:", err);
            const msg = this.extrairMensagemErro(err);
            STATE.emit("statusChanged", { text: `Erro na geração de waveforms: ${msg}`, active: true });
            if (window.showToast) window.showToast(`Erro na geração de waveforms: ${msg}`, "error");
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = `<i class="fa-solid fa-chart-simple"></i> <span class="btn-text">Ondas</span>`;
            }
        }
    }

    async promptRelinkProjectMedia(triggerEl = null) {
        const searchDir = await showPromptDialog({
            title: "Reconectar Arquivos Originais (Relink)",
            message: "Informe a pasta para buscar e reconectar automaticamente os arquivos originais perdidos:",
            defaultValue: "D:\\makinof-monstro\\",
            targetEl: triggerEl
        });
        if (!searchDir || !searchDir.trim()) return;

        try {
            STATE.emit("statusChanged", { text: "Buscando arquivos para relincar...", active: true });
            const res = await CapIAuAPI.relinkProject(STATE.currentProjectId || 1, searchDir.trim());
            const msg = `Relink concluído: ${res.total_relinked} mídia(s) reconectada(s) com sucesso.`;
            STATE.emit("statusChanged", { text: msg, active: true });
            if (window.showToast) window.showToast(msg, res.total_relinked > 0 ? "success" : "info");

            const { WaveformManager } = await import("./waveformManager.js");
            WaveformManager.clearCache();
            if (window.timelineRenderer) window.timelineRenderer.requestRedraw();
            if (window.libraryInstance) await window.libraryInstance.reloadData();
        } catch (err) {
            console.error("[Relink] Erro ao relincar:", err);
            const msg = this.extrairMensagemErro(err);
            if (window.showToast) window.showToast("Erro ao relincar mídias: " + msg, "error");
        }
    }

    // ── Triagem (E2.C2): limiar do filtro revisar:triagem e dropdowns de categoria ──

    async loadTriageReviewThreshold() {
        // Limiar usado por needsTriageReview() no searchParser (filtro revisar:triagem)
        try {
            const data = await CapIAuAPI.fetchResolvedSettings(STATE.currentProjectId || 1);
            const entry = data && data.values && data.values["triage.min_confidence"];
            if (entry && typeof entry.value === "number") {
                window.TRIAGE_REVIEW_THRESHOLD = entry.value;
            }
        } catch (e) {
            // Sem settings acessíveis, o filtro usa o default 0.55 espelhado no parser
        }
    }

    fillCategorySelect(selectEl, currentCategory) {
        if (!selectEl) return;
        selectEl.innerHTML = "";
        const placeholder = document.createElement("option");
        placeholder.value = "";
        placeholder.textContent = "— sem categoria —";
        placeholder.disabled = true;
        selectEl.appendChild(placeholder);
        Object.entries(CATEGORY_LABELS).forEach(([value, label]) => {
            const opt = document.createElement("option");
            opt.value = value;
            opt.textContent = label;
            selectEl.appendChild(opt);
        });
        selectEl.value = currentCategory && CATEGORY_LABELS[currentCategory] ? currentCategory : "";
    }

    categoryConfidenceLabel(item) {
        if (!item || item.category == null || item.category_confidence == null) return "";
        if (item.category_confidence >= 1.0) return "confirmada por você";
        return `IA: ${Math.round(item.category_confidence * 100)}%`;
    }

    // Lightbox / Visualizador de Fotos
    openLightbox(photo) {
        if (!this.lightbox) return;
        this.currentLightboxPhoto = photo;
        this.lightbox.style.display = "flex";
        this.lightboxImg.src = photo.proxy_path ? photo.proxy_path : photo.filepath;
        if (this.photoMinimapImg) {
            this.photoMinimapImg.src = photo.proxy_path ? photo.proxy_path : photo.filepath;
        }
        this.lightboxTitle.textContent = photo.filename;
        this.lightboxDesc.textContent = photo.description || "Sem descrição gerada por IA.";
        
        if (this.lightboxCounter) {
            const list = STATE.currentPhotoList || [];
            const idx = STATE.currentPhotoIndex;
            this.lightboxCounter.textContent = `Foto ${idx + 1} de ${list.length}`;
        }
        
        // Render Tags
        this.lightboxTags.innerHTML = "";
        if (photo.tags && photo.tags.length > 0) {
            photo.tags.forEach(tag => {
                const tagEl = document.createElement("span");
                tagEl.className = "badge badge-gray";
                tagEl.textContent = tag;
                this.lightboxTags.appendChild(tagEl);
            });
        }
        
        // Categoria da triagem (E2.C2): dropdown de correção
        this.fillCategorySelect(document.getElementById("photo-viewer-category"), photo.category);
        const photoCatConf = document.getElementById("photo-viewer-category-conf");
        if (photoCatConf) photoCatConf.textContent = this.categoryConfidenceLabel(photo);

        // Carrega Rostos Rotulados
        this.loadLightboxFaces(photo.id);

        // Resetar Zoom para a nova foto
        this.resetZoom();
    }

    closeLightbox() {
        if (this.lightbox) this.lightbox.style.display = "none";
        this.resetZoom();
    }

    initPhotoZoomControls() {
        this.photoViewport = document.getElementById("photo-viewer-viewport");
        this.photoWrapper = document.getElementById("photo-viewer-wrapper");
        this.photoMinimap = document.getElementById("photo-viewer-minimap");
        this.photoMinimapImg = document.getElementById("photo-viewer-minimap-img");
        this.photoMinimapRect = document.getElementById("photo-viewer-minimap-rect");

        this.photoScale = 1.0;
        this.photoPanX = 0;
        this.photoPanY = 0;
        this.isSpacePressed = false;
        this.isPhotoPanning = false;
        this.panStartX = 0;
        this.panStartY = 0;
        this.panInitialX = 0;
        this.panInitialY = 0;

        // Roda do mouse no viewport para zoom focado no cursor (1.0x a 10.0x)
        if (this.photoViewport) {
            this.photoViewport.addEventListener("wheel", (e) => {
                if (!this.lightbox || this.lightbox.style.display === "none") return;
                e.preventDefault();
                
                const delta = -e.deltaY;
                const factor = delta > 0 ? 1.25 : 0.8;
                const targetScale = Math.min(10.0, Math.max(1.0, (this.photoScale || 1.0) * factor));
                
                if (targetScale <= 1.01) {
                    this.resetZoom();
                } else {
                    this.zoomAtPoint(targetScale, e.clientX, e.clientY, false);
                }
            }, { passive: false });

            // Iniciar Pan com Mouse Down
            this.photoViewport.addEventListener("mousedown", (e) => {
                if (!this.lightbox || this.lightbox.style.display === "none") return;
                if (e.target.closest("#photo-viewer-minimap")) return;

                const isLeftClick = e.button === 0;
                const isMiddleClick = e.button === 1;

                if (this.isSpacePressed || isMiddleClick || (this.photoScale > 1.05 && isLeftClick)) {
                    this.isPhotoPanning = true;
                    this.panStartX = e.clientX;
                    this.panStartY = e.clientY;
                    this.panInitialX = this.photoPanX;
                    this.panInitialY = this.photoPanY;
                    if (this.photoViewport) this.photoViewport.classList.add("is-panning");
                    e.preventDefault();
                }
            });
        }

        // Window Mouse Move & Mouse Up para Arrastar (Pan)
        window.addEventListener("mousemove", (e) => {
            if (!this.isPhotoPanning) return;
            const dx = e.clientX - this.panStartX;
            const dy = e.clientY - this.panStartY;
            this.photoPanX = this.panInitialX + dx;
            this.photoPanY = this.panInitialY + dy;
            this.updatePhotoTransform(false);
        });

        window.addEventListener("mouseup", () => {
            if (this.isPhotoPanning) {
                this.isPhotoPanning = false;
                if (this.photoViewport) this.photoViewport.classList.remove("is-panning");
            }
        });

        // Atalho de Teclado: Barra de Espaço para Modo Pan
        window.addEventListener("keydown", (e) => {
            if (!this.lightbox || this.lightbox.style.display === "none" || this.lightbox.style.display === "") return;
            if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) return;
            
            if (e.code === "Space" && !this.isSpacePressed) {
                this.isSpacePressed = true;
                if (this.photoViewport) this.photoViewport.classList.add("space-mode");
                e.preventDefault();
            }
        });

        window.addEventListener("keyup", (e) => {
            if (e.code === "Space") {
                this.isSpacePressed = false;
                this.isPhotoPanning = false;
                if (this.photoViewport) {
                    this.photoViewport.classList.remove("space-mode", "is-panning");
                }
            }
        });

        // Interação com o Minimapa / Miniatura
        if (this.photoMinimap) {
            const handleMinimapNav = (e) => {
                if (!this.lightboxImg || !this.photoMinimap) return;
                const mmRect = this.photoMinimap.getBoundingClientRect();
                const clickX = e.clientX - mmRect.left;
                const clickY = e.clientY - mmRect.top;

                const normX = Math.min(1, Math.max(0, clickX / mmRect.width));
                const normY = Math.min(1, Math.max(0, clickY / mmRect.height));

                const imgW = this.lightboxImg.offsetWidth;
                const imgH = this.lightboxImg.offsetHeight;

                const targetOffsetX = (normX - 0.5) * imgW;
                const targetOffsetY = (normY - 0.5) * imgH;

                this.photoPanX = -targetOffsetX * (this.photoScale || 1.0);
                this.photoPanY = -targetOffsetY * (this.photoScale || 1.0);
                this.updatePhotoTransform(false);
            };

            let isMinimapDrag = false;
            this.photoMinimap.addEventListener("mousedown", (e) => {
                e.stopPropagation();
                e.preventDefault();
                isMinimapDrag = true;
                handleMinimapNav(e);
            });

            window.addEventListener("mousemove", (e) => {
                if (isMinimapDrag) {
                    handleMinimapNav(e);
                }
            });

            window.addEventListener("mouseup", () => {
                isMinimapDrag = false;
            });
        }
    }

    async analyzeCurrentPhoto() {
        const list = STATE.currentPhotoList;
        const currentIdx = STATE.currentPhotoIndex;
        if (!list || currentIdx === -1) return;
        const photo = list[currentIdx];
        if (!photo) return;
        
        if (!this.btnAnalyzePhoto) return;
        const originalHTML = this.btnAnalyzePhoto.innerHTML;
        
        try {
            this.btnAnalyzePhoto.disabled = true;
            this.btnAnalyzePhoto.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Analisando...';
            
            const res = await CapIAuAPI.analyzePhotoVision(photo.id);
            if (res && res.status === "success" && res.photo) {
                list[currentIdx] = res.photo;
                this.openLightbox(res.photo);
                STATE.emit("photosUpdated", list);
                STATE.emit("statusChanged", { text: `Foto ${photo.filename} analisada com sucesso!`, active: false });
            } else {
                alert("Erro ao processar análise da foto.");
            }
        } catch (err) {
            alert("Erro ao iniciar análise: " + err.message);
        } finally {
            this.btnAnalyzePhoto.disabled = false;
            this.btnAnalyzePhoto.innerHTML = originalHTML;
        }
    }

    navigatePhoto(direction) {
        const list = STATE.currentPhotoList;
        const currentIdx = STATE.currentPhotoIndex;
        if (list.length === 0 || currentIdx === -1) return;
        
        let newIdx = currentIdx + direction;
        if (newIdx < 0) newIdx = list.length - 1;
        if (newIdx >= list.length) newIdx = 0;
        
        STATE.currentPhotoIndex = newIdx;
        this.resetZoom();
        this.openLightbox(list[newIdx]);
    }

    toggleZoom(e) {
        if (!this.lightboxImg) return;
        
        // Se o usuário estava arrastando a foto (pan), ignora o clique de toggle zoom
        if (this.panStartX && this.panStartY && e) {
            const dist = Math.hypot(e.clientX - this.panStartX, e.clientY - this.panStartY);
            if (dist > 5) return;
        }

        if (this.photoScale > 1.2) {
            this.resetZoom();
        } else {
            const targetScale = 4.0;
            const mouseX = e ? e.clientX : null;
            const mouseY = e ? e.clientY : null;
            this.zoomAtPoint(targetScale, mouseX, mouseY, true);
        }
    }

    resetZoom() {
        this.photoScale = 1.0;
        this.photoPanX = 0;
        this.photoPanY = 0;
        this.isPhotoZoomed = false;
        this.updatePhotoTransform(true);
        if (this.photoMinimap) this.photoMinimap.style.display = "none";
    }

    zoomAtPoint(targetScale, mouseX, mouseY, animate = true) {
        if (!this.photoViewport || !this.photoWrapper || !this.lightboxImg) return;
        
        const clampedScale = Math.min(10.0, Math.max(1.0, targetScale));
        const vpRect = this.photoViewport.getBoundingClientRect();

        const mX = (mouseX !== null && mouseX !== undefined) ? mouseX : (vpRect.left + vpRect.width / 2);
        const mY = (mouseY !== null && mouseY !== undefined) ? mouseY : (vpRect.top + vpRect.height / 2);

        // Offset do mouse em relação ao centro do viewport
        const relMouseX = mX - (vpRect.left + vpRect.width / 2);
        const relMouseY = mY - (vpRect.top + vpRect.height / 2);

        // Coordenadas da imagem sob o cursor antes da escala
        const pointInImageX = (relMouseX - (this.photoPanX || 0)) / (this.photoScale || 1.0);
        const pointInImageY = (relMouseY - (this.photoPanY || 0)) / (this.photoScale || 1.0);

        // Novo pan para manter a mesma coordenada sob o cursor
        let newPanX = relMouseX - pointInImageX * clampedScale;
        let newPanY = relMouseY - pointInImageY * clampedScale;

        if (clampedScale <= 1.01) {
            newPanX = 0;
            newPanY = 0;
        }

        this.photoScale = clampedScale;
        this.photoPanX = newPanX;
        this.photoPanY = newPanY;

        this.updatePhotoTransform(animate);
    }

    updatePhotoTransform(animate = false) {
        if (!this.photoWrapper) return;

        if (animate) {
            this.photoWrapper.style.transition = "transform 0.2s cubic-bezier(0.25, 1, 0.5, 1)";
        } else {
            this.photoWrapper.style.transition = "none";
        }

        this.photoWrapper.style.transform = `translate3d(${this.photoPanX}px, ${this.photoPanY}px, 0px) scale(${this.photoScale})`;
        
        const isZoomed = this.photoScale > 1.05;
        this.isPhotoZoomed = isZoomed;

        if (this.lightboxImg) {
            this.lightboxImg.style.cursor = isZoomed ? "zoom-out" : "zoom-in";
        }

        if (this.btnZoomPhoto) {
            this.btnZoomPhoto.innerHTML = isZoomed ? '<i class="fa-solid fa-magnifying-glass-minus"></i>' : '<i class="fa-solid fa-magnifying-glass-plus"></i>';
        }

        if (this.photoMinimap) {
            if (isZoomed) {
                this.photoMinimap.style.display = "block";
                this.updateMinimap();
            } else {
                this.photoMinimap.style.display = "none";
            }
        }
    }

    updateMinimap() {
        if (!this.photoMinimap || !this.photoMinimapRect || !this.lightboxImg || !this.photoViewport) return;

        const imgW = this.lightboxImg.offsetWidth;
        const imgH = this.lightboxImg.offsetHeight;
        if (imgW === 0 || imgH === 0) return;

        const vpRect = this.photoViewport.getBoundingClientRect();
        const mmRect = this.photoMinimap.getBoundingClientRect();

        const scaledW = imgW * (this.photoScale || 1.0);
        const scaledH = imgH * (this.photoScale || 1.0);

        // Dimensões visíveis do viewport sobre a imagem ampliada
        const visW = Math.min(scaledW, vpRect.width);
        const visH = Math.min(scaledH, vpRect.height);

        // Fração visível
        const visFracW = visW / scaledW;
        const visFracH = visH / scaledH;

        // Renderização da miniatura (object-fit: contain)
        const imgAspect = imgW / imgH;
        const mmAspect = mmRect.width / mmRect.height;

        let mmImgW, mmImgH, mmImgX, mmImgY;
        if (imgAspect > mmAspect) {
            mmImgW = mmRect.width;
            mmImgH = mmRect.width / imgAspect;
            mmImgX = 0;
            mmImgY = (mmRect.height - mmImgH) / 2;
        } else {
            mmImgH = mmRect.height;
            mmImgW = mmRect.height * imgAspect;
            mmImgX = (mmRect.width - mmImgW) / 2;
            mmImgY = 0;
        }

        // Largura e altura do retângulo no minimapa
        const rectW = Math.max(8, Math.min(mmImgW, visFracW * mmImgW));
        const rectH = Math.max(8, Math.min(mmImgH, visFracH * mmImgH));

        // Posição do centro visível em coordenadas relativas da imagem (0 no centro)
        const centerX = -this.photoPanX / (this.photoScale || 1.0);
        const centerY = -this.photoPanY / (this.photoScale || 1.0);

        // Normalizado de 0 a 1 (onde 0.5 é o centro)
        const normCenterX = 0.5 + (centerX / imgW);
        const normCenterY = 0.5 + (centerY / imgH);

        let rectX = mmImgX + normCenterX * mmImgW - rectW / 2;
        let rectY = mmImgY + normCenterY * mmImgH - rectH / 2;

        // Clamping dentro dos limites da imagem no minimapa
        rectX = Math.max(mmImgX, Math.min(mmImgX + mmImgW - rectW, rectX));
        rectY = Math.max(mmImgY, Math.min(mmImgY + mmImgH - rectH, rectY));

        this.photoMinimapRect.style.left = `${rectX}px`;
        this.photoMinimapRect.style.top = `${rectY}px`;
        this.photoMinimapRect.style.width = `${rectW}px`;
        this.photoMinimapRect.style.height = `${rectH}px`;
    }

    async loadLightboxFaces(photoId) {
        if (!this.lightboxFaces) return;
        this.lightboxFaces.innerHTML = "";
        try {
            const faces = await CapIAuAPI.fetchPhotoFaces(photoId);
            faces.forEach(face => {
                const box = face.bounding_box;
                if (!box || box.length !== 4) return;
                
                const [x, y, w, h] = box;
                
                const faceDiv = document.createElement("div");
                faceDiv.className = "face-box";
                faceDiv.style.left = `${x * 100}%`;
                faceDiv.style.top = `${y * 100}%`;
                faceDiv.style.width = `${w * 100}%`;
                faceDiv.style.height = `${h * 100}%`;
                
                const label = face.name || "Quem é?";
                faceDiv.title = label;
                
                const nameTag = document.createElement("span");
                nameTag.className = "face-name-tag";
                nameTag.textContent = label;
                faceDiv.appendChild(nameTag);
                
                faceDiv.style.pointerEvents = "auto";
                faceDiv.addEventListener("click", async (e) => {
                    e.stopPropagation();
                    
                    let speakers = [];
                    try {
                        speakers = await CapIAuAPI.fetchProjectSpeakers(STATE.currentProjectId);
                    } catch (err) {
                        console.warn("Erro ao carregar speakers:", err);
                    }
                    
                    let promptMsg = "Digite o nome desta pessoa:\n";
                    if (speakers && speakers.length > 0) {
                        promptMsg += "\nFalantes/Pessoas existentes:\n" + speakers.join(", ") + "\n";
                    }
                    
                    const name = await showPromptDialog({
                        title: "Rotular Pessoa / Rosto",
                        message: promptMsg,
                        defaultValue: face.name || "",
                        targetEl: faceDiv
                    });
                    if (name !== null) {
                        const trimmedName = name.trim();
                        const res = await CapIAuAPI.labelFace(face.id, trimmedName);
                        await FaceManager.handleLabelResponse(res, face.id, () => {
                            this.loadLightboxFaces(photoId);
                        });
                    }
                });
                
                this.lightboxFaces.appendChild(faceDiv);
            });
        } catch (e) {
            console.error("Erro ao carregar rostos do lightbox:", e);
        }
    }

    initInspectorListeners() {
        if (this.inspectorListenersInitialized) return;
        this.inspectorListenersInitialized = true;

        const btnBack = document.getElementById("btn-inspector-back");
        if (btnBack) btnBack.addEventListener("click", () => this.closeMediaInspector());

        const btnMarkIn = document.getElementById("btn-inspector-mark-in");
        if (btnMarkIn) btnMarkIn.addEventListener("click", () => this.markInspectorIn());

        const btnMarkOut = document.getElementById("btn-inspector-mark-out");
        if (btnMarkOut) btnMarkOut.addEventListener("click", () => this.markInspectorOut());

        const btnSetThumb = document.getElementById("btn-inspector-set-thumb");
        if (btnSetThumb) {
            btnSetThumb.addEventListener("click", (e) => {
                if (STATE.activeVideo) this.setInspectorThumbnail(STATE.activeVideo, e.currentTarget);
            });
        }

        const btnAppend = document.getElementById("btn-inspector-append");
        if (btnAppend) {
            btnAppend.addEventListener("click", () => {
                if (STATE.activeVideo) this.appendInspectorToTimeline(STATE.activeVideo);
            });
        }

        const btnCopyNotes = document.getElementById("btn-inspector-copy-notes");
        if (btnCopyNotes) {
            btnCopyNotes.addEventListener("click", () => {
                if (STATE.activeVideo) this.copyInspectorNotes(STATE.activeVideo);
            });
        }

        // "+ vincular" (seção Temas deste clipe, no Índice): mostra ou esconde o formulário ali mesmo
        const btnToggleLink = document.getElementById("btn-inspector-toggle-link-theme");
        const linkForm = document.getElementById("inspector-link-theme-form");
        if (btnToggleLink && linkForm) {
            btnToggleLink.addEventListener("click", () => {
                linkForm.hidden = !linkForm.hidden;
                btnToggleLink.setAttribute("aria-expanded", String(!linkForm.hidden));
                if (!linkForm.hidden) document.getElementById("sel-inspector-link-theme")?.focus();
            });
        }

        // Link Theme Submit
        const btnLinkTheme = document.getElementById("btn-inspector-link-theme-submit");
        if (btnLinkTheme) {
            btnLinkTheme.addEventListener("click", async () => {
                const video = STATE.activeVideo;
                if (!video) return;
                const themeSelect = document.getElementById("sel-inspector-link-theme");
                const startTimeInput = document.getElementById("num-inspector-link-start");
                const endTimeInput = document.getElementById("num-inspector-link-end");
                const excerptTextarea = document.getElementById("txt-inspector-link-excerpt");
                
                const themeId = parseInt(themeSelect.value);
                const start = parseFloat(startTimeInput.value) || 0;
                const end = parseFloat(endTimeInput.value) || 0;
                const excerpt = excerptTextarea.value || "";

                if (!themeId) {
                    alert("Por favor, selecione um tema.");
                    return;
                }
                if (start >= end) {
                    alert("O tempo de início deve ser menor que o tempo de fim.");
                    return;
                }

                try {
                    await CapIAuAPI.addThemeSegmentManual(themeId, STATE.currentProjectId, video.id, start, end, "", excerpt);
                    alert("Tema vinculado com sucesso!");
                    excerptTextarea.value = "";
                    this.loadInspectorThemes(video);
                } catch(e) {
                    alert("Erro ao vincular tema: " + e.message);
                }
            });
        }

        // AI trigger buttons
        const btnASR = document.getElementById("btn-inspector-ai-transcribe");
        if (btnASR) {
            btnASR.addEventListener("click", async () => {
                const video = STATE.activeVideo;
                if (!video) return;
                if (!(await conferirNomesAntes({ rotulo: `Transcrever ${video.filename}`, acao: () => btnASR.click() }))) return;
                try {
                    await CapIAuAPI.transcribeVideo(video.id);
                    alert("Transcrição de áudio iniciada! Progresso na aba de tarefas.");
                } catch (e) {
                    alert("Erro ao iniciar transcrição: " + e.message);
                }
            });
        }

        const btnVision = document.getElementById("btn-inspector-ai-vision");
        if (btnVision) {
            btnVision.addEventListener("click", async () => {
                const video = STATE.activeVideo;
                if (!video) return;
                try {
                    await CapIAuAPI.analyzeVideoVision(video.id);
                    alert("Análise de visão iniciada! Progresso na aba de tarefas.");
                } catch (e) {
                    alert("Erro ao iniciar análise visual: " + e.message);
                }
            });
        }

        const btnInspectorSimilar = document.getElementById("btn-inspector-ai-similar");
        if (btnInspectorSimilar) {
            btnInspectorSimilar.addEventListener("click", () => {
                const video = STATE.activeVideo;
                if (!video) return;
                const player = document.getElementById("source-video");
                const ts = (player && isFinite(player.currentTime)) ? player.currentTime : 0.0;
                if (window.showSimilarMedia) window.showSimilarMedia("video", video.id, { timestamp: ts, label: video.filename });
            });
        }

        // Correção de categoria da triagem (E2.C2)
        const selInspectorCategory = document.getElementById("sel-inspector-category");
        if (selInspectorCategory) {
            selInspectorCategory.addEventListener("change", async () => {
                const video = STATE.activeVideo;
                const newCategory = selInspectorCategory.value;
                if (!video || !newCategory) return;
                try {
                    const res = await CapIAuAPI.updateVideoCategory(video.id, newCategory);
                    video.category = res.category;
                    video.category_confidence = 1.0;
                    video.video_type = res.video_type;
                    const catConfEl = document.getElementById("lbl-inspector-category-conf");
                    if (catConfEl) catConfEl.textContent = "confirmada por você";
                    STATE.emit("videosUpdated", STATE.allVideos);
                } catch (e) {
                    alert("Erro ao corrigir categoria: " + e.message);
                    selInspectorCategory.value = video.category || "";
                }
            });
        }

        const btnDetectFaces = document.getElementById("btn-inspector-ai-detect-faces");
        if (btnDetectFaces) {
            btnDetectFaces.addEventListener("click", async () => {
                const video = STATE.activeVideo;
                if (!video) return;
                try {
                    await CapIAuAPI.clusterFaces(STATE.currentProjectId);
                    alert("Agrupamento de rostos do projeto iniciado!");
                } catch (e) {
                    alert("Erro ao rodar agrupamento de rostos: " + e.message);
                }
            });
        }

        // Keyboard navigation I, O, E inside inspector
        document.addEventListener("keydown", (e) => {
            if (!this.mediaInspectorActive) return;
            if (window.isAnyModalOpen && window.isAnyModalOpen()) return;
            const activeTag = document.activeElement?.tagName?.toLowerCase();
            if (activeTag === "input" || activeTag === "textarea" || activeTag === "select" || document.activeElement?.isContentEditable) {
                return;
            }
            if (e.ctrlKey || e.metaKey || e.altKey) return;
            const key = e.key.toLowerCase();
            if (key === 'i') {
                e.preventDefault();
                this.markInspectorIn();
            } else if (key === 'o') {
                e.preventDefault();
                this.markInspectorOut();
            } else if (key === 'e') {
                e.preventDefault();
                if (STATE.activeVideo) this.appendInspectorToTimeline(STATE.activeVideo);
            }
        });

        // Tab selection listeners
        const tabs = document.querySelectorAll("#inspector-tabs .tab-btn");
        tabs.forEach(btn => {
            btn.addEventListener("click", () => {
                tabs.forEach(t => t.classList.remove("active"));
                btn.classList.add("active");
                const target = btn.dataset.inspectorTab;
                document.querySelectorAll(".inspector-tab-page").forEach(page => {
                    page.style.display = page.id === target ? "flex" : "none";
                });
            });
        });
    }

    toggleMediaInspector(video) {
        if (!video) return;
        this.initInspectorListeners();

        if (this.mediaInspectorActive && STATE.activeVideo && STATE.activeVideo.id === video.id) {
            this.closeMediaInspector();
        } else {
            this.openMediaInspector(video);
        }
    }

    openMediaInspector(video) {
        this.mediaInspectorActive = true;
        
        const sidebarLeft = document.getElementById("sidebar-left");
        const sidebarRight = document.getElementById("sidebar-right");
        
        // Salva dimensões anteriores do estado normal
        this.preInspectorLeftWidth = sidebarLeft.style.width || "350px";
        this.preInspectorLeftFlex = sidebarLeft.style.flex || "0 0 350px";
        this.preInspectorRightCollapsed = window.workspaceManager ? window.workspaceManager.isPanelCollapsed("sidebar-right") : (sidebarRight ? sidebarRight.classList.contains("collapsed") : true);

        // Salva a aba ativa da biblioteca antes de trocar
        const activeTabBtn = document.querySelector(".sidebar-left .tab-btn.active");
        this.preInspectorActiveTab = activeTabBtn ? activeTabBtn.dataset.tab : "tab-media";

        // Salva estado do source player (maximizado ou não)
        const sourcePanel = document.getElementById("source-player-panel");
        const programPanel = document.getElementById("program-player-panel");
        this.preInspectorSourceMaximized = sourcePanel ? sourcePanel.classList.contains("maximized") : false;
        this.preInspectorProgramMaximized = programPanel ? programPanel.classList.contains("maximized") : false;

        // Recolhe a barra direita
        if (sidebarRight && !this.preInspectorRightCollapsed) {
            if (window.collapseSidebar) window.collapseSidebar("right");
        }

        // Maximiza o source player se o program estiver visível (não maximizado)
        if (sourcePanel && !sourcePanel.classList.contains("maximized")) {
            const btnExpandSource = document.getElementById("btn-expand-source");
            if (btnExpandSource) btnExpandSource.click();
        }
        // Se o program estiver maximizado, troca para source maximizado
        if (programPanel && programPanel.classList.contains("maximized")) {
            const btnExpandProgram = document.getElementById("btn-expand-program");
            if (btnExpandProgram) btnExpandProgram.click();
            const btnExpandSource = document.getElementById("btn-expand-source");
            if (btnExpandSource && sourcePanel && !sourcePanel.classList.contains("maximized")) {
                btnExpandSource.click();
            }
        }

        // Recupera largura do inspetor salva ou usa 650px como padrão
        let inspectorWidth = 650;
        const savedInspectorWidth = localStorage.getItem("layout-dim-splitter-sidebar-left-inspector");
        if (savedInspectorWidth) {
            const parsed = parseInt(savedInspectorWidth);
            if (!isNaN(parsed)) inspectorWidth = parsed;
        }

        // Expande a esquerda
        sidebarLeft.style.width = `${inspectorWidth}px`;
        sidebarLeft.style.flex = `0 0 ${inspectorWidth}px`;

        // Alterna visualizações
        const mainView = document.getElementById("library-main-view");
        const inspectorView = document.getElementById("library-inspector-view");
        if (mainView) mainView.style.display = "none";
        if (inspectorView) inspectorView.style.display = "flex";

        window.dispatchEvent(new Event("resize"));

        // Carrega o Source Player com a mídia
        STATE.activeVideo = video;
        window.activeFocusedPlayer = "source";

        this.loadMediaInspector(video);
    }

    closeMediaInspector() {
        this.mediaInspectorActive = false;
        this.inspectorDialogueVideo = null; // fechar o Inspetor descarta os rascunhos de fala

        const sidebarLeft = document.getElementById("sidebar-left");
        const sidebarRight = document.getElementById("sidebar-right");

        // Restaura largura anterior da esquerda
        sidebarLeft.style.width = this.preInspectorLeftWidth || "350px";
        sidebarLeft.style.flex = this.preInspectorLeftFlex || "0 0 350px";

        // Restaura barra direita se necessário
        if (sidebarRight && !this.preInspectorRightCollapsed) {
            if (window.expandSidebar) window.expandSidebar("right");
        }

        // Restaura estado dos players
        const sourcePanel = document.getElementById("source-player-panel");
        const programPanel = document.getElementById("program-player-panel");

        // Se source estava maximizado pelo inspetor, desfaz
        if (sourcePanel && sourcePanel.classList.contains("maximized") && !this.preInspectorSourceMaximized) {
            const btnExpandSource = document.getElementById("btn-expand-source");
            if (btnExpandSource) btnExpandSource.click();
        }
        // Se program estava maximizado antes, restaura
        if (this.preInspectorProgramMaximized && programPanel && !programPanel.classList.contains("maximized")) {
            const btnExpandProgram = document.getElementById("btn-expand-program");
            if (btnExpandProgram) btnExpandProgram.click();
        }

        // Alterna visualizações de volta
        const mainView = document.getElementById("library-main-view");
        const inspectorView = document.getElementById("library-inspector-view");
        if (mainView) mainView.style.display = "flex";
        if (inspectorView) inspectorView.style.display = "none";

        const targetDoc = (window.popoutWindows?.["sidebar-left"]?.document && !window.popoutWindows["sidebar-left"].closed)
            ? window.popoutWindows["sidebar-left"].document
            : (this.activeDoc || document);

        // Restaura a aba ativa que o usuário tinha antes de abrir o inspetor
        if (this.preInspectorActiveTab) {
            const tabBtn = targetDoc.querySelector(`.sidebar-left .tab-btn[data-tab="${this.preInspectorActiveTab}"]`);
            if (tabBtn) tabBtn.click();
        }

        // Faz scroll até o card do vídeo ativo na biblioteca
        if (STATE.activeVideo) {
            const targetWin = targetDoc?.defaultView || window;
            targetWin.requestAnimationFrame(() => {
                const activeCard = targetDoc.querySelector(`.media-card.tree-file-item[data-video-id="${STATE.activeVideo.id}"]`);
                if (activeCard) {
                    activeCard.scrollIntoView({ block: "nearest", behavior: "smooth" });
                }
            });
        }

        window.dispatchEvent(new Event("resize"));
    }

    markInspectorIn() {
        const sourceVideo = document.getElementById("source-video");
        if (!sourceVideo) return;
        this.inspectorMarkerIn = sourceVideo.currentTime;
        this.updateInspectorMarkersUI();

        // Atualiza campos de tempo de tema se existirem
        const linkStart = document.getElementById("num-inspector-link-start");
        if (linkStart) linkStart.value = this.inspectorMarkerIn.toFixed(1);
    }

    markInspectorOut() {
        const sourceVideo = document.getElementById("source-video");
        if (!sourceVideo) return;
        this.inspectorMarkerOut = sourceVideo.currentTime;
        this.updateInspectorMarkersUI();

        // Atualiza campos de tempo de tema se existirem
        const linkEnd = document.getElementById("num-inspector-link-end");
        if (linkEnd) linkEnd.value = this.inspectorMarkerOut.toFixed(1);
    }

    updateInspectorMarkersUI() {
        const lblIn = document.getElementById("lbl-inspector-in");
        const lblOut = document.getElementById("lbl-inspector-out");
        if (lblIn) {
            lblIn.textContent = this.inspectorMarkerIn !== undefined && this.inspectorMarkerIn !== null 
                ? formatTimecode(this.inspectorMarkerIn).substring(3, 11) 
                : "00:00:00";
        }
        if (lblOut) {
            lblOut.textContent = this.inspectorMarkerOut !== undefined && this.inspectorMarkerOut !== null 
                ? formatTimecode(this.inspectorMarkerOut).substring(3, 11) 
                : "00:00:00";
        }
    }

    appendInspectorToTimeline(video) {
        if (!video) return;
        const sourceVideo = document.getElementById("source-video");
        const inTime = this.inspectorMarkerIn !== undefined && this.inspectorMarkerIn !== null ? this.inspectorMarkerIn : 0.0;
        const outTime = this.inspectorMarkerOut !== undefined && this.inspectorMarkerOut !== null ? this.inspectorMarkerOut : (sourceVideo ? sourceVideo.duration : 0.0);
        
        if (inTime >= outTime) {
            alert("Ponto In deve ser menor que o ponto Out.");
            return;
        }
        
        if (window.TIMELINE_STATE) {
            window.TIMELINE_STATE.addCut(video.id, inTime, outTime, null);
            alert("Sub-clipe adicionado à timeline!");
        } else {
            console.error("TIMELINE_STATE não encontrado.");
        }
        
        this.inspectorMarkerIn = null;
        this.inspectorMarkerOut = null;
        this.updateInspectorMarkersUI();
    }

    async setInspectorThumbnail(video, triggerBtn = null) {
        if (!video) return;
        const sourceVideo = document.getElementById("source-video");
        if (!sourceVideo) return;
        
        const timestamp = sourceVideo.currentTime;
        await window.setVideoThumbnail(video.id, timestamp, triggerBtn);
    }

    copyInspectorNotes(video) {
        if (!video) return;
        
        let markdown = `# Notas de Decupagem: ${video.filename}\n\n`;
        markdown += `**Título**: ${getFriendlyTitle(video)}\n`;
        markdown += `**Duração**: ${video.duration ? formatTimecode(video.duration) : "00:00:00"}\n\n`;
        
        markdown += `## Resumo Executivo\n`;
        markdown += `${video.summary || video.description || "Nenhum resumo disponível."}\n\n`;
        
        if (this.inspectorDialogueList && this.inspectorDialogueList.length > 0) {
            markdown += `## Índice de Tempos e Falas\n`;
            let currentSpeaker = null;
            let lastChapterTime = -100;
            this.inspectorDialogueList.forEach(d => {
                const timeDiff = d.start_time - lastChapterTime;
                if (d.speaker_id !== currentSpeaker || timeDiff > 40) {
                    currentSpeaker = d.speaker_id;
                    lastChapterTime = d.start_time;
                    const tc = formatTimecode(d.start_time).substring(3, 11);
                    markdown += `* **[${tc}]** *${d.speaker_id}*: "${d.text}"\n`;
                }
            });
        }
        
        navigator.clipboard.writeText(markdown)
            .then(() => alert("Notas de decupagem copiadas para a área de transferência!"))
            .catch(err => alert("Erro ao copiar notas: " + err));
    }

    // Defeito 20: corrigir a fala deixa o resumo e as etiquetas com o texto antigo. A tela avisa
    // (a marca vem de `video.analise_desatualizada`); refazer a análise é decisão do usuário.
    mostrarAvisoResumoDesatualizado(video) {
        const summaryEl = document.getElementById("inspector-summary");
        if (!summaryEl) return;
        let aviso = document.getElementById("inspector-resumo-desatualizado");
        const marca = String(video?.analise_desatualizada || "");
        if (!marca.includes("fala corrigida")) {
            if (aviso) aviso.remove();
            return;
        }
        if (!aviso) {
            aviso = document.createElement("div");
            aviso.id = "inspector-resumo-desatualizado";
            aviso.setAttribute("role", "status");
            aviso.style.cssText = "display:flex; align-items:flex-start; gap:var(--sp-6); padding:var(--sp-6) var(--sp-8); border-radius:6px; background:var(--t-tint-2, rgba(234,179,8,0.12)); border:1px solid var(--color-amber, #f59e0b); color:var(--text-primary); font-size:var(--fs-10); line-height:1.4;";
            summaryEl.insertAdjacentElement("afterend", aviso);
        }
        aviso.innerHTML = `<i class="fa-solid fa-triangle-exclamation" style="flex-shrink:0; margin-top:2px; color:var(--color-amber, #f59e0b);"></i><span><strong>Resumo desatualizado.</strong> A fala foi corrigida depois da análise: o resumo e as etiquetas vieram do texto antigo. Nada foi refeito. Reanalisar o vídeo atualiza (pode usar a IA paga).</span>`;
    }

    /** Cópia de trabalho cortada: o player congela a imagem depois do fim dela. */
    mostrarAvisoCopia(video) {
        const caixa = document.getElementById("inspector-aviso-copia");
        if (!caixa) return;
        const aviso = avisoDaCopia(video);
        caixa.style.display = aviso ? "flex" : "none";
        document.getElementById("inspector-aviso-copia-titulo").textContent = aviso?.titulo || "";
        document.getElementById("inspector-aviso-copia-texto").textContent = aviso?.texto || "";
    }

    async loadMediaInspector(video) {
        const titleIconEl = document.getElementById("inspector-media-title-icon");
        const titleTextEl = document.getElementById("inspector-media-title-text");
        const btnEditTitle = document.getElementById("btn-inspector-edit-title");
        const statusBadge = document.getElementById("inspector-media-status-badge");
        const summaryEl = document.getElementById("inspector-summary");
        
        if (titleIconEl) {
            titleIconEl.className = `fa-solid ${video.video_type === 'interview' ? 'fa-microphone-lines' : 'fa-film'}`;
        }
        if (titleTextEl) {
            titleTextEl.textContent = getFriendlyTitle(video);
            titleTextEl.title = getFriendlyTitle(video);
        }
        
        if (btnEditTitle) {
            btnEditTitle.onclick = (e) => {
                e.stopPropagation();
                if (!titleTextEl) return;
                if (titleTextEl.querySelector("input")) return;
                
                const currentVal = video.title || getFriendlyTitle(video) || video.filename || "";
                const input = document.createElement("input");
                input.type = "text";
                input.className = "inline-inspector-title-input";
                input.value = currentVal;
                input.style.cssText = "width: 100%; max-width: 280px; background: rgba(0,0,0,0.85); color: #fff; border: 1px solid var(--accent); border-radius: 4px; padding: 2px 6px; font-size: var(--fs-11); font-family: inherit; outline: none; box-shadow: 0 0 10px var(--t-glow, rgba(6,182,212,0.4));";
                
                titleTextEl.innerHTML = "";
                titleTextEl.appendChild(input);
                input.focus();
                input.select();
                
                let saved = false;
                const commit = async () => {
                    if (saved) return;
                    saved = true;
                    const newTitle = input.value.trim();
                    if (newTitle && newTitle !== currentVal) {
                        try {
                            await CapIAuAPI.updateVideoTitle(video.id, newTitle);
                            video.title = newTitle;
                            titleTextEl.textContent = newTitle;
                            titleTextEl.title = newTitle;
                            
                            // Atualiza os cards da biblioteca no DOM (em todas as janelas)
                            getAllLibraryDocuments().forEach(targetDoc => {
                                const cardTitle = targetDoc.querySelector(`.media-card[data-video-id="${video.id}"] .clip-title-text`);
                                if (cardTitle) cardTitle.textContent = newTitle;
                                
                                // Atualiza tooltip no card
                                const cardH4 = targetDoc.querySelector(`.media-card[data-video-id="${video.id}"] h4`);
                                if (cardH4) {
                                    const newTooltip = buildMediaTooltip(video, "video", false);
                                    cardH4.setAttribute("data-tooltip", newTooltip);
                                }
                            });
                            
                            if (typeof window.showToast === "function") {
                                window.showToast("Título atualizado com sucesso!", "success");
                            }
                        } catch (err) {
                            console.error("Erro ao salvar título:", err);
                            titleTextEl.textContent = currentVal;
                            alert("Erro ao salvar título: " + err.message);
                        }
                    } else {
                        titleTextEl.textContent = currentVal;
                    }
                };
                
                input.addEventListener("keydown", (eKey) => {
                    if (eKey.key === "Enter") {
                        eKey.preventDefault();
                        commit();
                    } else if (eKey.key === "Escape") {
                        saved = true;
                        titleTextEl.textContent = currentVal;
                    }
                });
                
                input.addEventListener("blur", () => {
                    commit();
                });
            };
        }
        
        if (statusBadge) {
            statusBadge.textContent = video.status || "Pendente";
            statusBadge.style.color = video.status === "analyzed" ? "var(--color-emerald)" : "var(--text-secondary)";
        }
        if (summaryEl) {
            summaryEl.textContent = video.summary || video.description || "Nenhum resumo ou metadado gerado para esta mídia.";
        }
        this.mostrarAvisoResumoDesatualizado(video);
        this.mostrarAvisoCopia(video);

        const warnBox = document.getElementById("inspector-warning-box");
        const warnText = document.getElementById("inspector-warning-text");
        if (warnBox && warnText) {
            if (video.error_message) {
                warnText.textContent = video.error_message;
                warnBox.style.display = "flex";
            } else {
                warnBox.style.display = "none";
            }
        }

        const btnMarkFailed = document.getElementById("btn-inspector-mark-failed");
        const btnMarkAnalyzed = document.getElementById("btn-inspector-mark-analyzed");
        
        if (btnMarkFailed) {
            btnMarkFailed.onclick = async () => {
                try {
                    await CapIAuAPI.overrideVideoStatus(video.id, "error");
                    video.status = "error";
                    video.error_message = "Marcado manualmente como falha visual pelo usuário.";
                    alert(`Mídia "${getFriendlyTitle(video)}" sinalizada como falha visual para reanálise.`);
                    if (window.libraryInstance) {
                        await window.libraryInstance.reloadData();
                    }
                    this.loadMediaInspector(video);
                } catch (e) {
                    alert("Erro ao alterar status: " + e.message);
                }
            };
        }

        if (btnMarkAnalyzed) {
            btnMarkAnalyzed.onclick = async () => {
                try {
                    await CapIAuAPI.overrideVideoStatus(video.id, "analyzed");
                    video.status = "analyzed";
                    video.error_message = null;
                    alert(`Mídia "${getFriendlyTitle(video)}" marcada como analisada (falha ignorada).`);
                    if (window.libraryInstance) {
                        await window.libraryInstance.reloadData();
                    }
                    this.loadMediaInspector(video);
                } catch (e) {
                    alert("Erro ao alterar status: " + e.message);
                }
            };
        }

        // Categoria da triagem (E2.C2): dropdown de correção
        this.fillCategorySelect(document.getElementById("sel-inspector-category"), video.category);
        const catConfEl = document.getElementById("lbl-inspector-category-conf");
        if (catConfEl) catConfEl.textContent = this.categoryConfidenceLabel(video);

        // Histórico de decupagem: o link só aparece quando existe versão anterior guardada
        const btnMetaHistory = document.getElementById("btn-inspector-metadata-history");
        if (btnMetaHistory) {
            btnMetaHistory.style.display = "none";
            btnMetaHistory.dataset.videoId = String(video.id);
            btnMetaHistory.onclick = () => this.openMetadataHistory(video);
            CapIAuAPI.fetchVideoMetadataHistory(video.id)
                .then(data => {
                    // O inspetor pode já ter trocado de mídia enquanto a resposta vinha
                    if (btnMetaHistory.dataset.videoId !== String(video.id)) return;
                    const total = (data.versions || []).length;
                    if (total === 0) return;
                    const lbl = document.getElementById("lbl-inspector-metadata-history");
                    if (lbl) lbl.textContent = total === 1 ? "ver 1 versão anterior" : `ver ${total} versões anteriores`;
                    btnMetaHistory.style.display = "inline-flex";
                })
                .catch(err => console.warn("Histórico de decupagem indisponível:", err));
        }

        this.inspectorMarkerIn = null;
        this.inspectorMarkerOut = null;
        this.updateInspectorMarkersUI();

        // Limpa campos de temas do form
        const linkStart = document.getElementById("num-inspector-link-start");
        const linkEnd = document.getElementById("num-inspector-link-end");
        if (linkStart) linkStart.value = "0";
        if (linkEnd) linkEnd.value = video.duration ? video.duration.toFixed(1) : "0";

        this.inspectorDialogueList = [];
        this.loadInspectorDialogue(video);
        this.loadInspectorThemes(video);
        this.loadInspectorFaces(video);
    }

    /** Data do SQLite (CURRENT_TIMESTAMP, em UTC) formatada no fuso do usuário. */
    formatarDataHistorico(raw) {
        if (!raw) return "data desconhecida";
        const d = new Date(String(raw).replace(" ", "T") + (String(raw).endsWith("Z") ? "" : "Z"));
        if (isNaN(d.getTime())) return String(raw);
        return d.toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
    }

    /** Monta um cartão de versão. `versao` nula = a decupagem que está no ar agora. */
    buildMetadataVersionCard(dados, { atual, video, onRestore }) {
        const card = document.createElement("div");
        card.style.cssText = "border: 1px solid " + (atual ? "rgba(6,182,212,0.45)" : "var(--border-glass)") +
            "; border-radius: 8px; padding: 10px 12px; background: rgba(255,255,255,0.02); display: flex; flex-direction: column; gap: 6px;";

        const header = document.createElement("div");
        header.style.cssText = "display: flex; align-items: center; gap: 8px; flex-wrap: wrap;";

        const selo = document.createElement("span");
        selo.style.cssText = "font-size: var(--fs-9); font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; padding: 2px 6px; border-radius: 4px; " +
            (atual ? "color: var(--accent); background: rgba(6,182,212,0.12);"
                   : "color: var(--text-muted); background: rgba(255,255,255,0.05);");
        selo.textContent = atual ? "no ar agora" : this.formatarDataHistorico(dados.created_at);
        header.appendChild(selo);

        const origem = document.createElement("span");
        const humano = dados.origem === "humano";
        origem.style.cssText = "font-size: var(--fs-9); font-weight: 600; padding: 2px 6px; border-radius: 4px; " +
            (humano ? "color: var(--color-emerald); background: rgba(16,185,129,0.12);"
                    : "color: var(--color-violet); background: rgba(138,92,246,0.12);");
        origem.textContent = humano ? "escrito à mão" : (dados.origem === "importado" ? "importado" : "gerado por IA");
        header.appendChild(origem);
        card.appendChild(header);

        const linha = (rotulo, valor, negrito) => {
            if (!valor) return;
            const wrap = document.createElement("div");
            wrap.style.cssText = "display: flex; flex-direction: column; gap: 2px;";
            const lbl = document.createElement("div");
            lbl.style.cssText = "font-size: var(--fs-9); font-weight: 700; color: var(--accent); text-transform: uppercase; letter-spacing: 0.5px;";
            lbl.textContent = rotulo;
            const txt = document.createElement("div");
            txt.style.cssText = "font-size: var(--fs-11); line-height: 1.45; white-space: pre-line; color: " +
                (negrito ? "var(--text-primary); font-weight: 600;" : "var(--text-secondary);");
            txt.textContent = valor;
            wrap.appendChild(lbl);
            wrap.appendChild(txt);
            card.appendChild(wrap);
        };

        linha("Título", dados.title, true);
        linha("Descrição", dados.description);
        linha("Resumo", dados.summary);

        const tags = Array.isArray(dados.tags) ? dados.tags : [];
        if (tags.length > 0) linha("Tags", tags.join(" · "));

        if (!dados.title && !dados.description && !dados.summary && tags.length === 0) {
            linha("Conteúdo", "(versão vazia)");
        }

        if (!atual && typeof onRestore === "function") {
            const btn = document.createElement("button");
            btn.className = "btn-secondary";
            btn.style.cssText = "align-self: flex-start; margin-top: 4px; height: 26px; padding: 0 12px; font-size: var(--fs-11); font-weight: 600; cursor: pointer; border-radius: 4px; border: 1px solid var(--border-glass); background: rgba(255,255,255,0.03); color: var(--text-primary); display: flex; align-items: center; gap: 6px;";
            btn.innerHTML = '<i class="fa-solid fa-rotate-left"></i> Restaurar esta versão';
            btn.onclick = () => onRestore(dados, btn);
            card.appendChild(btn);
        }

        return card;
    }

    /** Abre o modal com as versões anteriores da decupagem editorial. */
    async openMetadataHistory(video) {
        const modal = document.getElementById("metadata-history-modal");
        const list = document.getElementById("metadata-history-list");
        if (!modal || !list) return;

        if (!this._metadataHistoryBound) {
            this._metadataHistoryBound = true;
            const fechar = () => this.closeMetadataHistory();
            const btnX = document.getElementById("btn-close-metadata-history");
            const btnCancel = document.getElementById("btn-cancel-metadata-history");
            if (btnX) btnX.addEventListener("click", fechar);
            if (btnCancel) btnCancel.addEventListener("click", fechar);
            modal.addEventListener("click", (ev) => { if (ev.target === modal) fechar(); });
        }

        list.innerHTML = `<div style="font-size:var(--fs-11); color:var(--text-muted);">Carregando versões...</div>`;
        modal.classList.add("active");

        let data;
        try {
            data = await CapIAuAPI.fetchVideoMetadataHistory(video.id);
        } catch (err) {
            list.innerHTML = "";
            const erro = document.createElement("div");
            erro.style.cssText = "font-size:var(--fs-11); color:var(--color-rose);";
            erro.textContent = "Erro ao carregar o histórico: " + err.message;
            list.appendChild(erro);
            return;
        }

        const restaurar = async (versao, btn) => {
            const quando = this.formatarDataHistorico(versao.created_at);
            const ok = await (window.showConfirmPopover || showConfirmPopover)({
                targetEl: btn,
                title: "Restaurar Versão?",
                message: `Restaurar a versão de ${quando}?\n\nA decupagem que está no ar agora vai para o histórico, então dá para voltar atrás.`,
                confirmText: "Restaurar Versão",
                danger: false
            });
            if (!ok) return;
            btn.disabled = true;
            btn.style.opacity = "0.5";
            try {
                const res = await CapIAuAPI.restoreVideoMetadataVersion(video.id, versao.id);
                if (res && res.video) {
                    video.title = res.video.title;
                    video.description = res.video.description;
                    video.summary = res.video.summary;
                    video.tags = res.video.tags;
                }
                if (window.logManager) {
                    window.logManager.log("Decupagem", `Versão de ${quando} restaurada na mídia ${video.id}.`, "ACTION");
                }
                if (window.showToast) window.showToast("Versão restaurada.", "success");
                if (window.libraryInstance) await window.libraryInstance.reloadData();
                this.loadMediaInspector(video);
                await this.openMetadataHistory(video);
            } catch (err) {
                btn.disabled = false;
                btn.style.opacity = "1";
                if (window.showToast) window.showToast("Erro ao restaurar: " + err.message, "error");
                else alert("Erro ao restaurar: " + err.message);
            }
        };

        list.innerHTML = "";
        if (data.atual) {
            list.appendChild(this.buildMetadataVersionCard(data.atual, { atual: true, video }));
        }

        const versoes = data.versions || [];
        if (versoes.length === 0) {
            const vazio = document.createElement("div");
            vazio.style.cssText = "font-size: var(--fs-11); color: var(--text-muted); font-style: italic;";
            vazio.textContent = "Nenhuma versão anterior guardada ainda. A partir de agora, todo reprocessamento arquiva a decupagem que for substituída.";
            list.appendChild(vazio);
            return;
        }

        versoes.forEach(v => {
            list.appendChild(this.buildMetadataVersionCard(v, { atual: false, video, onRestore: restaurar }));
        });
    }

    closeMetadataHistory() {
        const modal = document.getElementById("metadata-history-modal");
        if (modal) modal.classList.remove("active");
    }

    /** Recarrega as falas do Inspetor de Mídia, só se ele ainda mostra este vídeo. */
    async refreshInspectorDialogue(videoId) {
        const video = this.inspectorDialogueVideo;
        if (!video || Number(video.id) !== Number(videoId)) return;
        await this.loadInspectorDialogue(video);
    }

    /**
     * Fila das operações que gravam falas (salvar, dividir, realinhar): uma por vez, na ordem pedida,
     * para quem edita rápido não esperar nem gravar por cima. A tela recarrega quando a fila esvazia.
     * `tarefa` devolve true se mudou a transcrição.
     */
    _naFilaDeFalas(video, tarefa) {
        this._falasNaFila = (this._falasNaFila || 0) + 1;
        this._videosComFalaMudada = this._videosComFalaMudada || new Map();
        const vez = (this._filaDeFalas || Promise.resolve()).then(async () => {
            try {
                if (await tarefa()) this._videosComFalaMudada.set(video.id, video);
            } finally {
                this._falasNaFila--;
                if (this._falasNaFila === 0) {
                    const mudados = [...this._videosComFalaMudada.values()];
                    this._videosComFalaMudada.clear();
                    for (const v of mudados) await this._recarregarAposMudarFala(v);
                }
            }
        });
        this._filaDeFalas = vez.catch(err => console.warn("Fila de falas:", err));
        return vez;
    }

    /** Leva a mudança de uma fala para a aba Falas, a timeline, o Índice e a própria lista. */
    async _recarregarAposMudarFala(video) {
        if (STATE.activeVideo?.id === video.id && window.panelsManager?.onVideoChanged) {
            await window.panelsManager.onVideoChanged(video);
        }
        if (window.panelsManager?._syncVideoOverlapMetadata) {
            await window.panelsManager._syncVideoOverlapMetadata(video.id);
        }
        if (typeof window !== "undefined" && typeof window.SEQUENCE_INDEX?.render === "function") {
            window.SEQUENCE_INDEX.render({ force: true });
        }
        await this.refreshInspectorDialogue(video.id);
    }

    /**
     * A fala como está no banco agora. Os tempos andam a cada gravação; usar os antigos deixaria
     * palavra repetida ou perdida na borda. Devolve também as palavras, quando precisou buscar.
     */
    async _falaAtual(video, fala, { comPalavras = false } = {}) {
        if (!comPalavras && !this._videosComFalaMudada?.has(video.id) && this.inspectorDialogueList?.includes(fala)) {
            return { fala, palavras: null };
        }
        const data = await CapIAuAPI.fetchTranscript(video.id);
        const dialogues = data.dialogues || [];
        const [indice] = casarRascunhosDeFala([{ original: fala }], dialogues).porIndice.keys();
        if (indice === undefined) throw new Error("esta fala mudou enquanto você editava. Confira o texto e tente de novo.");
        return { fala: dialogues[indice], palavras: data.words || [] };
    }

    /** O bloco que mostra esta fala agora (a lista pode ter sido refeita com a gravação em andamento). */
    _blocoDaFala(block, fala) {
        if (block.isConnected) return block;
        const blocos = [...document.querySelectorAll("#inspector-transcript-editor .inspector-dialogue-block")];
        const [indice] = casarRascunhosDeFala([{ original: fala }], blocos.map(b => b._fala)).porIndice.keys();
        return indice === undefined ? null : blocos[indice];
    }

    /** Marca na linha se há mudança não salva: faixa âmbar à esquerda e botão Salvar sempre à vista. */
    _marcarFalaNaoSalva(block) {
        const { texto, falante } = mudancaDaFala(block);
        block.classList.toggle("nao-salva", texto !== null || falante !== null);
    }

    /** Põe o cursor na fala seguinte (+1) ou anterior (-1) que a busca deixa à vista. */
    _irParaFala(block, direcao) {
        const irmao = b => direcao > 0 ? b.nextElementSibling : b.previousElementSibling;
        let alvo = irmao(block);
        while (alvo && (!alvo.classList.contains("inspector-dialogue-block") || alvo.style.display === "none")) alvo = irmao(alvo);
        if (!alvo) return;
        const area = alvo.querySelector(".txt-dialogue-text");
        area.focus({ preventScroll: true });
        const cursor = direcao > 0 ? 0 : area.value.length;
        area.setSelectionRange(cursor, cursor);
        alvo.scrollIntoView({ block: "nearest" });
    }

    /** Salva texto e falante do bloco. Devolve true se gravou. */
    async _salvarFala(video, block) {
        const falanteEscolhido = falanteDoBloco(block);
        const trocouFalante = mudancaDaFala(block).falante !== null;
        if (!falanteEscolhido || falanteEscolhido === "_new_") {
            window.showToast("O falante não pode ser vazio.", "error");
            return false;
        }
        const txtVal = normalizarFala(block.querySelector(".txt-dialogue-text").value);
        const pedido = JSON.stringify([txtVal, falanteEscolhido]);
        if (block._salvando === pedido) { // o mesmo texto já está na fila
            await this._filaDeFalas;
            return !block.classList.contains("nao-salva");
        }
        if (!txtVal && !await showConfirmPopover({
            targetEl: block.querySelector(".btn-dialogue-save"),
            title: "Apagar Fala?",
            message: "O texto está vazio. Salvar assim apaga esta fala da transcrição.",
            confirmText: "Apagar Fala",
            danger: true
        })) return false;

        const original = block._fala;
        block._salvando = pedido;
        block.classList.add("salvando");
        let salvou = false;
        await this._naFilaDeFalas(video, async () => {
            try {
                const { fala: d } = await this._falaAtual(video, block.isConnected ? block._fala : original);
                const selectedSpeaker = trocouFalante ? falanteEscolhido : d.speaker_id;
                // 1. Primeiro renomeia o falante se necessário
                if (selectedSpeaker !== d.speaker_id) {
                    await CapIAuAPI.renameSpeaker(video.id, d.speaker_id, selectedSpeaker, false, d.start_time, d.end_time);
                }
                // 2. Edita o texto do diálogo
                const resp = await CapIAuAPI.editDialogueSegment(video.id, d.start_time, d.end_time, txtVal, selectedSpeaker, { projectId: STATE.currentProjectId });
                salvou = true;
                const atual = this._blocoDaFala(block, original);
                if (atual) {
                    marcarFalaSalva(atual, { ...d, text: txtVal, speaker_id: selectedSpeaker });
                    this._marcarFalaNaoSalva(atual);
                }
                if (resp && resp.analise_desatualizada) {
                    // O texto mudou e já havia resumo: só avisa (a análise não é refeita sozinha)
                    video.analise_desatualizada = resp.analise_desatualizada;
                    const naLista = (STATE.allVideos || []).find(v => v.id === video.id);
                    if (naLista) naLista.analise_desatualizada = resp.analise_desatualizada;
                    if (Number(this.inspectorDialogueVideo?.id) === Number(video.id)) this.mostrarAvisoResumoDesatualizado(video);
                    window.showToast("Fala corrigida. O resumo e as etiquetas ficaram desatualizados.", "warning");
                } else {
                    const modeLabel = formatDialogueAlignmentMode(resp?.alignment_mode);
                    window.showToast(modeLabel ? `Fala atualizada (alinhamento: ${modeLabel}).` : "Fala atualizada com sucesso!", "success");
                }
            } catch (e) {
                window.showToast(`Erro ao salvar fala: ${extractApiErrorDetail(e)}`, "error");
            } finally {
                if (block._salvando === pedido) {
                    block._salvando = null;
                    block.classList.remove("salvando");
                }
            }
            return salvou;
        });
        return salvou;
    }

    /**
     * Divide a fala. Com `noCursor`, na palavra em que está o cursor do texto (salvando antes o que
     * mudou); sem ele, no ponto em que está o player.
     */
    async _dividirFala(video, block, { noCursor = false } = {}) {
        const area = block.querySelector(".txt-dialogue-text");
        const { fala, texto, cursor } = { fala: block._fala, texto: area.value, cursor: area.selectionStart };
        const tempoDoPlayer = document.getElementById("source-video")?.currentTime ?? fala.start_time;
        if (noCursor) {
            const antes = normalizarFala(texto.slice(0, cursor));
            if (!antes || !normalizarFala(texto.slice(cursor))) {
                window.showToast("Para dividir, ponha o cursor entre duas palavras da fala.", "info");
                return;
            }
        } else if (tempoDoPlayer < fala.start_time || tempoDoPlayer > fala.end_time) {
            window.showToast("Leve o player para um ponto dentro desta fala, ou use Ctrl+Enter para dividir no cursor do texto.", "info");
            return;
        }
        const divisao = await pedirDivisaoDeFala({
            message: "Digite o nome/ID do novo falante a partir deste ponto:",
            defaultValue: falanteDoBloco(block) + "_2",
            targetEl: block.querySelector(".btn-dialogue-split")
        });
        if (!divisao) {
            area.focus({ preventScroll: true });
            return;
        }
        if (noCursor && block.classList.contains("nao-salva") && !await this._salvarFala(video, block)) return;
        const salva = block.isConnected ? block._fala : { ...fala, text: normalizarFala(texto), speaker_id: falanteDoBloco(block) };
        await this._naFilaDeFalas(video, async () => {
            try {
                let ponto = tempoDoPlayer;
                if (noCursor) {
                    const atual = await this._falaAtual(video, salva, { comPalavras: true });
                    ponto = tempoDoCursorNaFala(texto, cursor, palavrasDaFala(atual.palavras, atual.fala));
                    if (ponto === null) throw new Error("não achei a palavra do cursor. Divida pelo ponto do player.");
                }
                await CapIAuAPI.splitTranscript(video.id, ponto, divisao.falante, divisao.aplicarSeguintes);
                this._focarFalaEm = ponto;
                window.showToast("Fala dividida.", "success");
                return true;
            } catch (e) {
                window.showToast(`Erro ao dividir fala: ${extractApiErrorDetail(e)}`, "error");
                return false;
            }
        });
    }

    /** Realinha os tempos das palavras: de uma fala (`block`) ou, sem ele, do vídeo inteiro. */
    async _realinharFalas(video, btn, block = null) {
        if (btn.dataset.realignBusy === "1") return;
        const origHtml = btn.innerHTML;
        btn.dataset.realignBusy = "1";
        btn.classList.add("btn-thumb-click-pulse");
        btn.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i>';
        btn.disabled = true;
        const original = block?._fala;
        let ok = false;
        try {
            await this._naFilaDeFalas(video, async () => {
                const trecho = {};
                if (block) {
                    const { fala: d } = await this._falaAtual(video, block.isConnected ? block._fala : original);
                    trecho.startTime = d.start_time;
                    trecho.endTime = d.end_time;
                }
                const resp = await CapIAuAPI.realignTranscript(video.id, { ...trecho, projectId: STATE.currentProjectId });
                const fb = formatRealignFeedback(resp);
                ok = fb.ok;
                window.showToast(fb.message, fb.toastType);
                return ok;
            });
        } catch (err) {
            window.showToast(`Falha ao realinhar tempos: ${extractApiErrorDetail(err)}`, "error");
        }
        const restore = () => {
            btn.innerHTML = origHtml;
            btn.disabled = !block && !(this.inspectorDialogueList?.length > 0);
            btn.classList.remove("btn-thumb-click-pulse");
            delete btn.dataset.realignBusy;
        };
        if (!ok) return restore();
        btn.innerHTML = '<i class="fa-solid fa-check" style="color: var(--color-cyan);"></i>';
        setTimeout(restore, 1200);
    }

    /** Uma linha da lista: tempo, falante, texto e as ações da fala. */
    _criarBlocoDeFala(video, d, falantes) {
        const block = document.createElement("div");
        block.className = "inspector-dialogue-block";
        block._fala = d;
        block.innerHTML = `
            <span class="inspector-dialogue-time" title="Levar o player para este ponto"></span>
            <div class="inspector-dialogue-speaker">
                <select class="nle-select sel-dialogue-speaker" aria-label="Falante"><option value="_new_">+ Criar Novo Falante...</option></select>
                <input type="text" class="input-new-speaker" placeholder="Nome..." aria-label="Nome do novo falante" style="display:none;">
            </div>
            <textarea class="inspector-dialogue-text-area txt-dialogue-text" rows="1" aria-label="Texto da fala"></textarea>
            <div class="inspector-dialogue-actions">
                <button type="button" class="btn-flat-action cyan btn-dialogue-realign" aria-label="Realinhar" data-tooltip="Realinhar tempos das palavras desta fala"><i class="fa-solid fa-arrows-left-right-to-line"></i></button>
                <button type="button" class="btn-flat-action cyan btn-dialogue-split" aria-label="Dividir" data-tooltip="Dividir no ponto do player (Ctrl+Enter divide no cursor do texto)"><i class="fa-solid fa-scissors"></i></button>
                <button type="button" class="btn-flat-action cyan btn-dialogue-save" aria-label="Salvar" data-tooltip="Salvar e realinhar as palavras (Enter salva e vai para a próxima)"><i class="fa-solid fa-floppy-disk"></i></button>
            </div>
        `;
        const select = block.querySelector(".sel-dialogue-speaker");
        const novo = block.querySelector(".input-new-speaker");
        const area = block.querySelector(".txt-dialogue-text");
        const tempo = block.querySelector(".inspector-dialogue-time");
        area.defaultValue = d.text;
        incluirFalantesNaLista(block, [d.speaker_id, ...falantes]);
        select.value = select.title = d.speaker_id;
        this._mostrarTempoDaFala(block);

        // Falante: trocar na lista ou digitar um nome novo
        select.addEventListener("change", () => {
            if (select.value === "_new_") {
                select.style.display = "none";
                novo.style.display = "block";
                novo.focus();
            }
            select.title = select.value;
            this._marcarFalaNaoSalva(block);
        });
        novo.addEventListener("input", () => this._marcarFalaNaoSalva(block));
        novo.addEventListener("blur", () => {
            if (novo.value.trim() || novo.style.display === "none") return;
            select.value = block._fala.speaker_id;
            select.style.display = "";
            novo.style.display = "none";
            this._marcarFalaNaoSalva(block);
        });
        novo.addEventListener("keydown", (e) => {
            if (e.isComposing || (e.key !== "Enter" && e.key !== "Escape")) return;
            e.preventDefault();
            e.stopPropagation();
            if (e.key === "Escape") novo.value = "";
            else if (novo.value.trim()) this._salvarFala(video, block);
            area.focus({ preventScroll: true }); // sem nome digitado, o blur devolve a lista
        });

        // Texto: só o que a edição usa sai do comportamento normal do campo
        area.addEventListener("input", () => this._marcarFalaNaoSalva(block));
        area.addEventListener("keydown", (e) => {
            const acao = acaoDaTeclaNaFala(e, area);
            if (!acao) return;
            e.stopPropagation();
            if (acao === "proxima" || acao === "anterior") {
                const antes = area.selectionStart;
                setTimeout(() => {
                    const parou = area.ownerDocument.activeElement === area && area.selectionStart === antes;
                    if (parou) this._irParaFala(block, acao === "proxima" ? 1 : -1);
                }, 0);
                return;
            }
            e.preventDefault();
            const mudou = block.classList.contains("nao-salva");
            if (acao === "salvar") {
                if (mudou) this._salvarFala(video, block);
                if (normalizarFala(area.value)) this._irParaFala(block, 1);
            } else if (acao === "dividir") {
                this._dividirFala(video, block, { noCursor: true });
            } else if (acao === "cancelar") {
                if (!mudou) return area.blur();
                desfazerFala(block);
                this._marcarFalaNaoSalva(block);
            }
        });

        tempo.addEventListener("click", () => window.player.sourcePlayer.seek(block._fala.start_time));
        block.querySelector(".btn-dialogue-realign").addEventListener("click", (e) => this._realinharFalas(video, e.currentTarget, block));
        block.querySelector(".btn-dialogue-split").addEventListener("click", () => this._dividirFala(video, block));
        block.querySelector(".btn-dialogue-save").addEventListener("click", () => this._salvarFala(video, block));
        return block;
    }

    _mostrarTempoDaFala(block) {
        const tempo = block.querySelector(".inspector-dialogue-time");
        tempo.dataset.time = block._fala.start_time;
        tempo.textContent = formatTimecode(block._fala.start_time).substring(3, 11);
    }

    /** Filtra a lista pela busca. A fala em edição nunca some debaixo do cursor. */
    _filtrarFalas() {
        const editor = document.getElementById("inspector-transcript-editor");
        const query = (document.getElementById("inspector-transcript-search")?.value || "").toLowerCase().trim();
        let matchesCount = 0;
        editor.querySelectorAll(".inspector-dialogue-block").forEach(b => {
            const text = b.querySelector(".txt-dialogue-text").value.toLowerCase();
            const match = !query || text.includes(query) || falanteDoBloco(b).toLowerCase().includes(query);
            b.style.display = match || b.contains(b.ownerDocument.activeElement) ? "" : "none";
            if (match) matchesCount++;
        });
        const countEl = document.getElementById("inspector-search-count");
        if (countEl) countEl.textContent = query ? `${matchesCount} encontrados` : "";
    }

    /**
     * Põe as falas na lista. Se só os tempos andaram (salvar, realinhar), acerta as linhas no lugar:
     * cursor, rolagem, busca, desfazer do campo e texto não salvo ficam como estão. Se as falas são
     * outras (dividir, trocar falante), refaz a lista e devolve rascunhos, rolagem e cursor.
     */
    _mostrarFalas(video, editorContainer, dialogues, falantes, mesmoVideo) {
        const blocos = mesmoVideo ? [...editorContainer.querySelectorAll(".inspector-dialogue-block")] : [];
        const mesmasFalas = blocos.length > 0 && blocos.length === dialogues.length
            && blocos.every((b, i) => b._fala.text === dialogues[i].text && b._fala.speaker_id === dialogues[i].speaker_id);
        if (mesmasFalas) {
            blocos.forEach((b, i) => {
                b._fala = dialogues[i];
                this._mostrarTempoDaFala(b);
                incluirFalantesNaLista(b, falantes);
            });
            return;
        }

        const rascunhos = casarRascunhosDeFala(mesmoVideo ? coletarRascunhosDeFala(editorContainer) : [], dialogues);
        this.inspectorDialogueOrphans.push(...rascunhos.orfaos);
        const preserveScrollTop = blocos.length ? editorContainer.scrollTop : 0;
        const campo = editorContainer.ownerDocument.activeElement;
        const emEdicao = blocos.find(b => b.contains(campo) && campo.matches("textarea, input"));
        const foco = emEdicao && {
            fala: emEdicao._fala,
            seletor: campo.matches("textarea") ? ".txt-dialogue-text" : ".input-new-speaker",
            selecao: [campo.selectionStart, campo.selectionEnd]
        };

        editorContainer.innerHTML = "";
        if (dialogues.length === 0) {
            editorContainer.innerHTML = `<div style="font-size:var(--fs-11); color:var(--text-muted);">Sem falas disponíveis para edição.</div>`;
        }
        dialogues.forEach((d, index) => {
            const block = this._criarBlocoDeFala(video, d, falantes);
            aplicarRascunhoDeFala(block, rascunhos.porIndice.get(index));
            this._marcarFalaNaoSalva(block);
            editorContainer.appendChild(block);
        });
        this._mostrarRascunhosOrfaos(editorContainer);
        editorContainer.scrollTop = preserveScrollTop;

        const novos = [...editorContainer.querySelectorAll(".inspector-dialogue-block")];
        const focarEm = this._focarFalaEm;
        this._focarFalaEm = null;
        if (novos.length && Number.isFinite(focarEm)) {
            const area = novos.reduce((a, b) => Math.abs(b._fala.start_time - focarEm) < Math.abs(a._fala.start_time - focarEm) ? b : a)
                .querySelector(".txt-dialogue-text");
            area.focus({ preventScroll: true });
            area.setSelectionRange(0, 0);
            area.scrollIntoView({ block: "nearest" });
        } else if (foco) {
            const [indice] = casarRascunhosDeFala([{ original: foco.fala }], dialogues).porIndice.keys();
            const alvo = novos[indice]?.querySelector(foco.seletor);
            if (alvo && alvo.style.display !== "none") {
                alvo.focus({ preventScroll: true });
                alvo.setSelectionRange(...foco.selecao);
            }
        }
        this._filtrarFalas();
    }

    /** Texto digitado cuja fala mudou ou sumiu na recarga: fica à vista para copiar, nunca some calado. */
    _mostrarRascunhosOrfaos(editorContainer) {
        this.inspectorDialogueOrphans.forEach(rascunho => {
            if (rascunho.texto === null) return;
            const aviso = document.createElement("div");
            aviso.className = "inspector-dialogue-rascunho-orfao";
            aviso.style.cssText = "border: 1px solid var(--color-amber, #f59e0b); border-radius: 6px; padding: var(--sp-6) var(--sp-8); font-size: var(--fs-11); color: var(--text-muted);";
            aviso.innerHTML = `
                <div style="display:flex; justify-content:space-between; align-items:center; gap:var(--sp-6);">
                    <span>Texto não salvo: a fala original mudou. Copie o que precisar.</span>
                    <button type="button" class="btn-flat-action" style="font-size: var(--fs-9);">Descartar</button>
                </div>
                <textarea class="inspector-dialogue-text-area" readonly></textarea>
            `;
            aviso.querySelector("textarea").value = rascunho.texto;
            aviso.querySelector("button").addEventListener("click", () => {
                this.inspectorDialogueOrphans = this.inspectorDialogueOrphans.filter(r => r !== rascunho);
                aviso.remove();
            });
            editorContainer.prepend(aviso);
        });
    }

    async loadInspectorDialogue(video) {
        const chaptersList = document.getElementById("inspector-chapters-list");
        const editorContainer = document.getElementById("inspector-transcript-editor");

        // Na recarga do mesmo vídeo a lista continua na tela até as falas novas chegarem: some só se
        // o vídeo mudou. Assim quem está digitando não perde o campo (nem manda teclas à timeline).
        const mesmoVideo = Number(this.inspectorDialogueVideo?.id) === Number(video.id)
            && Boolean(editorContainer?.querySelector(".inspector-dialogue-block"));
        this.inspectorDialogueVideo = video;
        const pedido = this.inspectorDialogueSeq = (this.inspectorDialogueSeq || 0) + 1;

        if (!mesmoVideo) {
            this.inspectorDialogueOrphans = [];
            this._focarFalaEm = null;
            const busca = document.getElementById("inspector-transcript-search");
            if (busca) busca.value = "";
            const contagem = document.getElementById("inspector-search-count");
            if (contagem) contagem.textContent = "";
            if (chaptersList) chaptersList.innerHTML = `<div style="font-size:var(--fs-11); color:var(--text-muted);">Carregando índice...</div>`;
            if (editorContainer) editorContainer.innerHTML = `<div style="font-size:var(--fs-11); color:var(--text-muted);">Carregando diálogos...</div>`;
        }

        try {
            const data = await CapIAuAPI.fetchTranscript(video.id);
            if (pedido !== this.inspectorDialogueSeq) return; // já há recarga mais nova
            const dialogues = data.dialogues || [];
            this.inspectorDialogueList = dialogues;

            // Render Índice
            if (chaptersList) {
                chaptersList.innerHTML = "";
                if (dialogues.length === 0) {
                    chaptersList.innerHTML = `<div style="font-size:var(--fs-11); color:var(--text-muted);">Sem transcrição disponível para gerar índice.</div>`;
                } else {
                    let currentSpeaker = null;
                    let lastChapterTime = -100;
                    dialogues.forEach(d => {
                        const timeDiff = d.start_time - lastChapterTime;
                        if (d.speaker_id !== currentSpeaker || timeDiff > 40) {
                            currentSpeaker = d.speaker_id;
                            lastChapterTime = d.start_time;
                            
                            const item = document.createElement("div");
                            item.className = "timeline-chapter-item";
                            
                            item.innerHTML = `
                                <span class="timeline-chapter-time" data-time="${d.start_time}"></span>
                                <span class="timeline-chapter-speaker"></span>
                                <div class="timeline-chapter-text"></div>
                            `;
                            const [tempo, falante, texto] = item.children;
                            tempo.textContent = tempoCurto(formatTimecode(d.start_time));
                            falante.textContent = falante.title = d.speaker_id;
                            texto.textContent = d.text;
                            
                            item.querySelector(".timeline-chapter-time").addEventListener("click", () => {
                                window.player.sourcePlayer.seek(d.start_time);
                            });
                            
                            chaptersList.appendChild(item);
                        }
                    });
                }
            }

            // Botão "Realinhar tempos" (vídeo inteiro) na aba Transcrição do Inspetor de Mídia
            const btnRealignAll = document.getElementById("btn-inspector-realign-all");
            if (btnRealignAll) {
                if (btnRealignAll.dataset.realignBusy !== "1") {
                    btnRealignAll.disabled = dialogues.length === 0;
                }
                btnRealignAll.onclick = () => {
                    if (this.inspectorDialogueList?.length > 0) this._realinharFalas(video, btnRealignAll);
                };
            }

            // Render Editor de Transcrição
            if (editorContainer) {
                // Carrega todos os falantes conhecidos do projeto para o dropdown
                const speakersList = dialogues.length === 0 ? []
                    : await CapIAuAPI.fetchProjectSpeakers(STATE.currentProjectId).catch(() => []);
                if (pedido !== this.inspectorDialogueSeq) return;
                this._mostrarFalas(video, editorContainer, dialogues, speakersList, mesmoVideo);
                const searchInput = document.getElementById("inspector-transcript-search");
                if (searchInput) searchInput.oninput = () => this._filtrarFalas();
            }

        } catch(e) {
            if (pedido !== this.inspectorDialogueSeq) return;
            console.warn("Sem transcrição disponível:", e);
            if (mesmoVideo) return; // a recarga falhou: fica o que já estava na tela, com o que foi digitado
            if (chaptersList) chaptersList.innerHTML = `<div style="font-size:var(--fs-11); color:var(--text-muted);">Mídia de B-roll sem índice. Carregando frames de visão...</div>`;
            if (editorContainer) editorContainer.innerHTML = `<div style="font-size:var(--fs-11); color:var(--text-muted);">Falas não disponíveis.</div>`;

            // Se for broll, carrega descrições de visão
            if (video.video_type === "broll" || video.status === "analyzed") {
                try {
                    const data = await CapIAuAPI.fetchVideoVision(video.id, STATE.currentProjectId);
                    const frames = data.frames || [];
                    if (chaptersList) {
                        chaptersList.innerHTML = "";
                        if (frames.length === 0) {
                            chaptersList.innerHTML = `<div style="font-size:var(--fs-11); color:var(--text-muted);">Nenhuma descrição visual disponível.</div>`;
                        } else {
                            frames.forEach(f => {
                                const item = document.createElement("div");
                                item.className = "timeline-chapter-item";
                                item.innerHTML = `
                                    <span class="timeline-chapter-time" data-time="${f.timestamp}"></span>
                                    <div class="timeline-chapter-text is-cena"></div>
                                `;
                                const [tempo, texto] = item.children;
                                tempo.textContent = tempoCurto(formatTimecode(f.timestamp));
                                texto.textContent = f.description || "Descrição de cena";
                                item.querySelector(".timeline-chapter-time").addEventListener("click", () => {
                                    window.player.sourcePlayer.seek(f.timestamp);
                                });
                                chaptersList.appendChild(item);
                            });
                        }
                    }
                } catch(err) {
                    if (chaptersList) chaptersList.innerHTML = `<div style="font-size:var(--fs-11); color:var(--text-muted);">Sem frames de visão processados.</div>`;
                }
            }
        }
    }

    async loadInspectorThemes(video) {
        const themesList = document.getElementById("inspector-themes-list");
        const themeSelect = document.getElementById("sel-inspector-link-theme");

        if (themesList) themesList.innerHTML = `<div style="font-size:var(--fs-11); color:var(--text-muted);">Carregando temas...</div>`;
        if (themeSelect) themeSelect.innerHTML = `<option value="">Carregando...</option>`;

        try {
            const themesData = await CapIAuAPI.fetchThemes(STATE.currentProjectId);
            const themes = themesData.themes || [];
            
            // Popula dropdown select
            if (themeSelect) {
                themeSelect.innerHTML = `<option value="">-- Selecione o Tema Narrativo --</option>`;
                themes.forEach(t => {
                    const opt = document.createElement("option");
                    opt.value = t.id;
                    opt.textContent = t.title;
                    themeSelect.appendChild(opt);
                });
            }

            if (themesList) {
                themesList.innerHTML = "";
                let hasThemes = false;

                for (const theme of themes) {
                    const segsData = await CapIAuAPI.fetchThemeSegments(theme.id);
                    const segments = segsData.segments || [];
                    const matchingSegs = segments.filter(s => s.video_id === video.id);

                    if (matchingSegs.length > 0) {
                        hasThemes = true;
                        
                        matchingSegs.forEach(seg => {
                            const card = document.createElement("div");
                            card.className = "inspector-theme-card";
                            
                            const timecodeStart = formatTimecode(seg.start_time || 0).substring(3, 11);
                            const timecodeEnd = formatTimecode(seg.end_time || 0).substring(3, 11);
                            
                            card.innerHTML = `
                                <div class="inspector-theme-title">${theme.title}</div>
                                <div class="inspector-theme-desc" style="font-size: var(--fs-9); color: var(--text-muted);">Intervalo: ${timecodeStart} - ${timecodeEnd}</div>
                                ${seg.text_excerpt ? `<div class="inspector-theme-excerpt">"${seg.text_excerpt}"</div>` : ''}
                                <button class="inspector-theme-delete-btn" data-segment-id="${seg.id}" title="Desvincular tema"><i class="fa-solid fa-trash-can"></i></button>
                            `;

                            // Delete segment link
                            card.querySelector(".inspector-theme-delete-btn").addEventListener("click", async (e) => {
                                e.stopPropagation();
                                const deleteBtn = e.currentTarget || card.querySelector(".inspector-theme-delete-btn");
                                const ok = await (window.showConfirmPopover || showConfirmPopover)({
                                    targetEl: deleteBtn,
                                    title: "Desvincular Tema?",
                                    message: `Deseja desvincular o tema "${theme.title}" deste segmento? O agrupamento por IA não o põe de volta neste tema.`,
                                    confirmText: "Desvincular",
                                    danger: true
                                });
                                if (ok) {
                                    try {
                                        await CapIAuAPI.deleteThemeSegment(seg.id);
                                        if (window.showToast) window.showToast("Tema desvinculado com sucesso!", "info", deleteBtn);
                                        this.loadInspectorThemes(video);
                                    } catch(err) {
                                        if (window.showToast) window.showToast("Erro ao desvincular tema: " + err.message, "error", deleteBtn);
                                    }
                                }
                            });

                            themesList.appendChild(card);
                        });
                    }
                }

                if (!hasThemes) {
                    themesList.innerHTML = `<div style="font-size:var(--fs-11); color:var(--text-muted);">Nenhum tema vinculado a este clipe. Use “+ vincular” para ligar um.</div>`;
                }
            }

        } catch (e) {
            console.warn("Erro ao carregar temas:", e);
            if (themesList) themesList.innerHTML = `<div style="font-size:var(--fs-11); color:var(--text-muted);">Falha ao carregar temas narrativos.</div>`;
        }
    }

    async loadInspectorFaces(video) {
        const grid = document.getElementById("inspector-faces-grid");
        if (grid) grid.innerHTML = `<div style="font-size:var(--fs-11); color:var(--text-muted); grid-column: 1/-1;">Carregando rostos...</div>`;

        try {
            const faces = await CapIAuAPI.fetchVideoFaces(video.id).catch(() => []);
            if (grid) {
                grid.innerHTML = "";
                if (faces.length === 0) {
                    grid.innerHTML = `<div style="font-size:var(--fs-11); color:var(--text-muted); grid-column: 1/-1;">Nenhum rosto detectado neste clipe de vídeo.</div>`;
                } else {
                    faces.forEach(face => {
                        const card = document.createElement("div");
                        card.className = "inspector-face-card";
                        
                        const timecode = formatTimecode(face.timestamp || 0).substring(3, 11);
                        
                        card.innerHTML = `
                            <img src="/api/faces/face/${face.id}/thumbnail" class="inspector-face-thumb" onerror="this.src='https://placehold.co/60x60/11131a/cyan?text=Face'">
                            <span class="inspector-face-time" title="Buscar no Source Player">${timecode}</span>
                            <input type="text" class="inspector-face-input" value="${face.name || 'Pessoa Desconhecida'}" placeholder="Nome do rosto...">
                            <button class="btn-primary btn-face-save" style="font-size: var(--fs-8); padding: var(--sp-2) var(--sp-6); border-radius: 4px; border:none; background:var(--t-tint-2, color-mix(in srgb, var(--t-accent, rgb(6, 182, 212)) 10%, transparent)); color:var(--accent); font-weight:bold; cursor:pointer; width: 100%; margin-top:var(--sp-2);">Salvar Rótulo</button>
                        `;

                        card.querySelector(".inspector-face-time").addEventListener("click", () => {
                            window.player.sourcePlayer.seek(face.timestamp);
                        });

                        const input = card.querySelector(".inspector-face-input");
                        const btnSave = card.querySelector(".btn-face-save");

                        btnSave.addEventListener("click", async () => {
                            const name = input.value.trim();
                            if (!name) return;
                            try {
                                await CapIAuAPI.labelFace(face.id, name);
                                alert("Identidade do rosto confirmada!");
                                this.loadInspectorFaces(video);
                                // Dispara evento global
                                STATE.emit("videoFacesUpdated", video.id);
                            } catch(err) {
                                alert("Erro ao rotular rosto: " + err.message);
                            }
                        });

                        grid.appendChild(card);
                    });
                }
            }
        } catch(e) {
            console.warn("Erro ao carregar faces do inspetor:", e);
            if (grid) grid.innerHTML = `<div style="font-size:var(--fs-11); color:var(--text-muted); grid-column: 1/-1;">Erro ao processar rostos detectados.</div>`;
        }
    }
}

window.showToast = function(message, type = "info") {
    let container = document.getElementById("nle-toast-container");
    if (!container) {
        container = document.createElement("div");
        container.id = "nle-toast-container";
        container.style.cssText = "position:fixed; bottom:24px; right:24px; z-index:10000; display:flex; flex-direction:column; gap:8px; pointer-events:none;";
        document.body.appendChild(container);
    }
    const toast = document.createElement("div");
    toast.className = "nle-toast";
    const iconMap = {
        success: '<i class="fa-solid fa-circle-check" style="color: var(--accent);"></i>',
        error: '<i class="fa-solid fa-circle-xmark" style="color: var(--color-rose);"></i>',
        info: '<i class="fa-solid fa-circle-info" style="color: var(--color-violet);"></i>'
    };
    const iconHtml = iconMap[type] || iconMap.info;
    toast.innerHTML = `${iconHtml} <span>${message}</span>`;
    container.appendChild(toast);
    setTimeout(() => {
        toast.style.animation = "nleToastOut 0.25s cubic-bezier(0.16, 1, 0.3, 1) forwards";
        setTimeout(() => toast.remove(), 250);
    }, 2200);
};

window.setVideoThumbnail = async function(videoId, timestamp, triggerBtn = null) {
    if (!videoId && videoId !== 0) return false;
    
    let origHtml = "";
    if (triggerBtn) {
        origHtml = triggerBtn.innerHTML;
        triggerBtn.classList.remove("btn-thumb-click-pulse");
        void triggerBtn.offsetWidth;
        triggerBtn.classList.add("btn-thumb-click-pulse");
        triggerBtn.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i>';
        triggerBtn.disabled = true;
        triggerBtn.style.pointerEvents = "none";
    }

    try {
        const response = await fetch(`/api/video/${videoId}/thumbnail?timestamp=${timestamp}`, {
            method: "POST"
        });
        if (response.ok) {
            const respData = await response.json().catch(() => ({}));
            const ver = Date.now();
            if (STATE.activeVideo && STATE.activeVideo.id === videoId) {
                STATE.activeVideo._thumbVersion = ver;
                STATE.activeVideo.thumbnail_time = timestamp;
            }
            const target = (STATE.allVideos || []).find(v => v.id === videoId);
            if (target) {
                target._thumbVersion = ver;
                target.thumbnail_time = timestamp;
                if (respData.palette_hex) {
                    target.palette_hex = respData.palette_hex;
                    target.palette_temp = respData.palette_temp;
                }
            }
            if (window.libraryScrollIndex?.colorExtractor) {
                window.libraryScrollIndex.colorExtractor.invalidateMedia("vid", videoId);
                if (respData.palette_hex) {
                    const best = window.libraryScrollIndex.colorExtractor.getBestPaletteColor(respData.palette_hex);
                    if (best) window.libraryScrollIndex.colorExtractor.cache.set(`vid_${videoId}`, best);
                    window.libraryScrollIndex.colorExtractor.scheduleSaveToStorage();
                }
                window.libraryScrollIndex.requestRibbonRedraw();
            }

            // Atualiza diretamente os cards da biblioteca sem recriar o DOM nem resetar o scroll em todas as janelas (principal e destacadas)
            const allDocs = getAllLibraryDocuments();
            allDocs.forEach(doc => {
                const cards = doc.querySelectorAll(`.gallery-item[data-video-id="${videoId}"], .tree-file-item[data-video-id="${videoId}"], .media-card[data-video-id="${videoId}"]`);
                cards.forEach(cardEl => {
                    if (cardEl._mediaData) {
                        cardEl._mediaData.thumbnail_time = timestamp;
                        cardEl._mediaData._thumbVersion = ver;
                    }
                    if (window._galleryController) {
                        cardEl._crucialStart = window._galleryController.getTargetStart(cardEl._mediaData);
                    }
                    const gImg = cardEl.querySelector(".gallery-thumb-img");
                    if (gImg) {
                        cardEl._defaultSrc = `/api/video/${videoId}/thumbnail?v=${ver}`;
                        gImg.src = cardEl._defaultSrc;
                    }
                });

                const cardThumbnails = doc.querySelectorAll(`.tree-file-item[data-video-id="${videoId}"] .media-thumbnail, .media-card[data-video-id="${videoId}"] .media-thumbnail`);
                cardThumbnails.forEach(thumbEl => {
                    let img = thumbEl.querySelector("img");
                    if (img) {
                        img.src = `/api/video/${videoId}/thumbnail?v=${ver}`;
                        img.style.display = "";
                        const icon = thumbEl.querySelector("i.fa-solid");
                        if (icon) icon.remove();
                    } else {
                        const fallbackIcon = (target && target.video_type === 'interview') ? 'fa-microphone-lines' : 'fa-film';
                        const icon = thumbEl.querySelector("i.fa-solid");
                        if (icon) icon.remove();
                        img = doc.createElement("img");
                        img.alt = "Thumb";
                        img.loading = "lazy";
                        img.decoding = "async";
                        img.onerror = function() {
                            this.onerror = null;
                            this.style.display = 'none';
                            if (this.parentNode) {
                                this.parentNode.insertAdjacentHTML('beforeend', `<i class="fa-solid ${fallbackIcon}"></i>`);
                            }
                        };
                        img.src = `/api/video/${videoId}/thumbnail?v=${ver}`;
                        thumbEl.prepend(img);
                    }
                });

                // Atualiza miniaturas nas tarefas caso estejam abertas
                const taskImgs = doc.querySelectorAll(`.task-item[data-video-id="${videoId}"] img, .task-item[data-task-id="thumbs-${videoId}"] img, .task-item[data-task-id="${videoId}"] img`);
                taskImgs.forEach(img => {
                    img.src = `/api/video/${videoId}/thumbnail?v=${ver}`;
                });
            });

            // Notifica ouvintes específicos sem acionar rebuild destrutivo da biblioteca
            STATE.emit("videoThumbnailUpdated", { videoId, version: ver, video: target });
            
            if (triggerBtn) {
                triggerBtn.innerHTML = '<i class="fa-solid fa-check" style="color: var(--accent);"></i>';
            }
            
            window.showToast("Miniatura definida com sucesso!", "success");
            
            if (triggerBtn) {
                setTimeout(() => {
                    triggerBtn.innerHTML = origHtml;
                    triggerBtn.disabled = false;
                    triggerBtn.style.pointerEvents = "";
                    triggerBtn.classList.remove("btn-thumb-click-pulse");
                }, 1200);
            }
            return true;
        } else {
            const err = await response.json().catch(() => ({}));
            const msg = err.detail || "Desconhecido";
            window.showToast("Erro ao definir miniatura: " + msg, "error");
            
            if (triggerBtn) {
                triggerBtn.innerHTML = origHtml;
                triggerBtn.disabled = false;
                triggerBtn.style.pointerEvents = "";
                triggerBtn.classList.remove("btn-thumb-click-pulse");
            }
            return false;
        }
    } catch (e) {
        console.error("Erro ao salvar miniatura:", e);
        window.showToast("Erro de rede ao salvar miniatura.", "error");
        
        if (triggerBtn) {
            triggerBtn.innerHTML = origHtml;
            triggerBtn.disabled = false;
            triggerBtn.style.pointerEvents = "";
            triggerBtn.classList.remove("btn-thumb-click-pulse");
        }
        return false;
    }
};

window.setCustomThumbnail = window.setVideoThumbnail;

/**
 * Extrator e cache de cores dominantes para mídias da biblioteca.
 * Extrai amostras ponderadas de miniaturas via offscreen canvas 16x16 ou aproveita metadados de paleta.
 */
class MediaColorExtractor {
    constructor() {
        this.cache = new Map();
        this.offscreenCanvas = null;
        this.offscreenCtx = null;
        this._storageSaveTimer = null;
        this._currentProjectId = null;
        this.initForProject();
    }

    initForProject(projectId = null) {
        if (!projectId) {
            projectId = (typeof getActiveProjectId === "function" ? getActiveProjectId() : (window.STATE?.currentProjectId || 1));
        }
        this._currentProjectId = projectId;
        this.cache.clear();
        try {
            // Limpa chave v1 antiga se existir para remover classificações legadas sem ponderação de dominância
            if (typeof localStorage !== "undefined" && localStorage.getItem(`capiau_media_colors_proj_${projectId}`)) {
                localStorage.removeItem(`capiau_media_colors_proj_${projectId}`);
            }
            const raw = typeof localStorage !== "undefined" ? localStorage.getItem(`capiau_media_colors_v2_proj_${projectId}`) : null;
            if (raw) {
                const parsed = JSON.parse(raw);
                if (parsed && typeof parsed === "object") {
                    for (const [k, v] of Object.entries(parsed)) {
                        if (typeof v === "string" && v.startsWith("#")) {
                            this.cache.set(k, v);
                        }
                    }
                }
            }
        } catch (e) {
            console.warn("[MediaColorExtractor] Falha ao carregar cache do localStorage:", e);
        }
    }

    scheduleSaveToStorage() {
        if (this._storageSaveTimer) return;
        this._storageSaveTimer = setTimeout(() => {
            this._storageSaveTimer = null;
            const projectId = this._currentProjectId || (typeof getActiveProjectId === "function" ? getActiveProjectId() : (window.STATE?.currentProjectId || 1));
            try {
                const obj = {};
                let count = 0;
                for (const [k, v] of this.cache.entries()) {
                    obj[k] = v;
                    if (++count > 4000) break;
                }
                if (typeof localStorage !== "undefined") {
                    localStorage.setItem(`capiau_media_colors_v2_proj_${projectId}`, JSON.stringify(obj));
                }
            } catch (e) {
                console.warn("[MediaColorExtractor] Falha ao salvar cache no localStorage:", e);
            }
        }, 300);
    }

    invalidateMedia(type, id) {
        const key = `${type}_${id}`;
        this.cache.delete(key);
        this.scheduleSaveToStorage();
    }

    getBestPaletteColor(paletteData) {
        if (!paletteData) return null;
        let list = paletteData;
        if (typeof list === "string") {
            try { list = JSON.parse(list); } catch (e) { list = [list]; }
        }
        if (!Array.isArray(list) || list.length === 0) return null;
        const cleanList = list.filter(c => typeof c === "string" && c.startsWith("#"));
        if (cleanList.length === 0) return null;
        if (cleanList.length === 1) return cleanList[0];

        // Avalia luminosidade e saturação ponderada pela dominância do cluster k-means OpenCV
        let bestColor = null;
        let bestScore = -1;

        for (let idx = 0; idx < cleanList.length; idx++) {
            const hex = cleanList[idx];
            const clean = hex.replace("#", "");
            const val = parseInt(clean.length === 3 ? clean.split("").map(ch => ch + ch).join("") : clean, 16) || 0;
            const r = (val >> 16) & 255;
            const g = (val >> 8) & 255;
            const b = val & 255;
            const lum = 0.299 * r + 0.587 * g + 0.114 * b;
            
            // Rejeita letterbox preto (<20) e estouro de branco puro (>245)
            if (lum < 20 || lum > 245) continue;
            
            const max = Math.max(r, g, b);
            const min = Math.min(r, g, b);
            const sat = max > 0 ? (max - min) / max : 0;
            const lumMidWeight = 1 - Math.abs(lum - 128) / 128;
            
            // Pondera pela dominância de cluster (índice 0 é o cluster mais abundante de pixels da cena)
            // Impede que acentos isolados de 5% sobreponham o tom ambiente dominante
            const dominanceWeight = Math.max(0.25, 1.0 - (idx * 0.22));
            const score = (sat * 1.4 + lumMidWeight * 0.6) * dominanceWeight;
            
            if (score > bestScore) {
                bestScore = score;
                bestColor = hex;
            }
        }
        return bestColor || cleanList[0];
    }

    getOffscreenCtx() {
        if (!this.offscreenCtx && typeof document !== "undefined") {
            this.offscreenCanvas = document.createElement("canvas");
            this.offscreenCanvas.width = 16;
            this.offscreenCanvas.height = 16;
            this.offscreenCtx = this.offscreenCanvas.getContext("2d", { willReadFrequently: true });
        }
        return this.offscreenCtx;
    }

    getColor(itemEl, allVideos, allPhotos) {
        if (!itemEl) return "#64748b";

        // Caso 1: Pasta (Diretório / Bin)
        if (itemEl.classList.contains("tree-folder-header")) {
            const folderPath = itemEl.dataset?.folderPath || itemEl.getAttribute("data-folder-path") || "";
            if (folderPath && virtualFolderColors && virtualFolderColors[folderPath]) {
                return virtualFolderColors[folderPath];
            }
            const folderName = itemEl.querySelector(".folder-name")?.textContent?.trim() || "";
            if (folderName && virtualFolderColors && virtualFolderColors[folderName]) {
                return virtualFolderColors[folderName];
            }

            // Agregação: busca mídias pertencentes a esta pasta
            const folderVideos = (allVideos || []).filter(v => (v.virtual_folder || "root") === folderName || (v.virtual_folder || "root") === folderPath);
            if (folderVideos.length > 0) {
                for (const v of folderVideos) {
                    const c = this.getVideoColor(v);
                    if (c && c !== "#475569" && c !== "#64748b") return c;
                }
            }
            return "#8b5cf6"; // Violeta padrão do CapIAu para pastas
        }

        // Caso 1.5: Cabeçalho da Galeria Clean (.gallery-sticky-header)
        if (itemEl.classList.contains("gallery-sticky-header")) {
            const sceneColor = itemEl.style.getPropertyValue("--scene-color");
            if (sceneColor) return sceneColor.trim();
            const blockEl = itemEl.closest(".gallery-block");
            const groupKey = blockEl?.dataset?.groupKey || "";
            if (groupKey && typeof virtualFolderColors !== "undefined" && virtualFolderColors[groupKey]) {
                return virtualFolderColors[groupKey];
            }
            const headerTitle = itemEl.querySelector(".gallery-header-title span:last-child")?.textContent?.replace(/^📁\s*/, "").trim() || "";
            if (headerTitle && typeof virtualFolderColors !== "undefined" && virtualFolderColors[headerTitle]) {
                return virtualFolderColors[headerTitle];
            }
            if (blockEl) {
                const firstMedia = blockEl.querySelector(".gallery-item");
                if (firstMedia) {
                    const c = this.getColor(firstMedia, allVideos, allPhotos);
                    if (c && c !== "#64748b" && c !== "#475569") return c;
                }
            }
            return "#8b5cf6"; // Violeta padrão do CapIAu para cabeçalhos de bloco
        }

        // Caso 2: Vídeo
        if (itemEl.hasAttribute("data-video-id") || Boolean(itemEl.dataset?.videoId)) {
            const rawVidId = itemEl.getAttribute("data-video-id") || itemEl.dataset?.videoId;
            const vidId = parseInt(rawVidId, 10);
            const video = (allVideos || []).find(v => v.id === vidId);
            return this.getVideoColor(video, itemEl);
        }

        // Caso 3: Foto
        if (itemEl.hasAttribute("data-photo-id") || Boolean(itemEl.dataset?.photoId)) {
            const rawPhotoId = itemEl.getAttribute("data-photo-id") || itemEl.dataset?.photoId;
            const photoId = parseInt(rawPhotoId, 10);
            const photo = (allPhotos || []).find(p => p.id === photoId);
            return this.getPhotoColor(photo, itemEl);
        }

        return "#64748b";
    }

    getVideoColor(video, itemEl = null) {
        if (!video) return "#64748b";
        const key = `vid_${video.id}`;
        if (this.cache.has(key)) return this.cache.get(key);

        // 1. Metadados salvos no banco (palette_hex)
        if (video.palette_hex) {
            const bestHex = this.getBestPaletteColor(video.palette_hex);
            if (bestHex) {
                this.cache.set(key, bestHex);
                this.scheduleSaveToStorage();
                return bestHex;
            }
        }

        // 2. Extração via miniatura carregada no DOM
        if (itemEl) {
            const img = itemEl.querySelector("img");
            if (img && img.complete && img.naturalWidth > 0) {
                const hex = this.sampleImageColor(img);
                if (hex) {
                    this.cache.set(key, hex);
                    this.scheduleSaveToStorage();
                    return hex;
                }
            } else if (img && !img._colorExtractScheduled) {
                img._colorExtractScheduled = true;
                img.addEventListener("load", () => {
                    const hex = this.sampleImageColor(img);
                    if (hex) {
                        this.cache.set(key, hex);
                        this.scheduleSaveToStorage();
                        if (window.libraryScrollIndex && typeof window.libraryScrollIndex.requestRibbonRedraw === "function") {
                            window.libraryScrollIndex.requestRibbonRedraw();
                        }
                    }
                }, { once: true });
            }
        }

        // 3. Estimativa por categoria / tipo
        const isInterview = video.video_type === "interview";
        const fallback = isInterview ? "#d97706" : "#475569";
        return fallback;
    }

    getPhotoColor(photo, itemEl = null) {
        if (!photo) return "#64748b";
        const key = `photo_${photo.id}`;
        if (this.cache.has(key)) return this.cache.get(key);

        if (photo.palette_hex) {
            const bestHex = this.getBestPaletteColor(photo.palette_hex);
            if (bestHex) {
                this.cache.set(key, bestHex);
                this.scheduleSaveToStorage();
                return bestHex;
            }
        }

        if (itemEl) {
            const img = itemEl.querySelector("img");
            if (img && img.complete && img.naturalWidth > 0) {
                const hex = this.sampleImageColor(img);
                if (hex) {
                    this.cache.set(key, hex);
                    this.scheduleSaveToStorage();
                    return hex;
                }
            } else if (img && !img._colorExtractScheduled) {
                img._colorExtractScheduled = true;
                img.addEventListener("load", () => {
                    const hex = this.sampleImageColor(img);
                    if (hex) {
                        this.cache.set(key, hex);
                        this.scheduleSaveToStorage();
                        if (window.libraryScrollIndex && typeof window.libraryScrollIndex.requestRibbonRedraw === "function") {
                            window.libraryScrollIndex.requestRibbonRedraw();
                        }
                    }
                }, { once: true });
            }
        }

        return "#10b981"; // Esmeralda padrão de foto
    }

    sampleImageColor(img) {
        try {
            const ctx = this.getOffscreenCtx();
            if (!ctx || !img.naturalWidth || !img.naturalHeight) return null;
            ctx.clearRect(0, 0, 16, 16);
            ctx.drawImage(img, 0, 0, 16, 16);
            const data = ctx.getImageData(0, 0, 16, 16).data;
            let rSum = 0, gSum = 0, bSum = 0, validWeight = 0;
            let allR = 0, allG = 0, allB = 0, allCount = 0;

            for (let i = 0; i < data.length; i += 4) {
                const r = data[i];
                const g = data[i + 1];
                const b = data[i + 2];
                const a = data[i + 3];
                if (a < 128) continue;

                allR += r;
                allG += g;
                allB += b;
                allCount++;

                const lum = 0.299 * r + 0.587 * g + 0.114 * b;
                // Ignora letterbox preto (<18) e estouro de branco puro (>248)
                if (lum > 18 && lum < 248) {
                    const max = Math.max(r, g, b);
                    const min = Math.min(r, g, b);
                    const sat = max > 0 ? (max - min) / max : 0;
                    const weight = 1 + sat * 1.5;

                    rSum += r * weight;
                    gSum += g * weight;
                    bSum += b * weight;
                    validWeight += weight;
                }
            }

            if (validWeight > 0) {
                const finalR = Math.round(rSum / validWeight);
                const finalG = Math.round(gSum / validWeight);
                const finalB = Math.round(bSum / validWeight);
                return `#${((1 << 24) + (finalR << 16) + (finalG << 8) + finalB).toString(16).slice(1)}`;
            } else if (allCount > 0) {
                const finalR = Math.round(allR / allCount);
                const finalG = Math.round(allG / allCount);
                const finalB = Math.round(allB / allCount);
                return `#${((1 << 24) + (finalR << 16) + (finalG << 8) + finalB).toString(16).slice(1)}`;
            }
            return "#475569";
        } catch (err) {
            return null;
        }
    }
}

/**
 * Converte cor hexadecimal (#rgb ou #rrggbb) para trio numérico RGB [r, g, b].
 */
export function hexToRgb(hex) {
    if (!hex || typeof hex !== "string") return [6, 182, 212];
    const clean = hex.replace("#", "").trim();
    if (clean.length === 3) {
        const rVal = parseInt(clean[0] + clean[0], 16);
        const gVal = parseInt(clean[1] + clean[1], 16);
        const bVal = parseInt(clean[2] + clean[2], 16);
        return [
            isNaN(rVal) ? 6 : rVal,
            isNaN(gVal) ? 182 : gVal,
            isNaN(bVal) ? 212 : bVal
        ];
    }
    const val = parseInt(clean, 16);
    if (isNaN(val) || clean.length < 6) return [6, 182, 212];
    return [(val >> 16) & 255, (val >> 8) & 255, val & 255];
}

/**
 * Garante piso mínimo de luminosidade para cores escuras contra fundo dark,
 * preservando rigorosamente o matiz (hue/tonalidade) original da mídia.
 * @param {string} hex - Cor hexadecimal
 * @param {number} floorL - Piso de luminosidade mínima [0.0 - 1.0], padrão 0.60
 */
export function calculateBoostedColor(hex, floorL = 0.60) {
    const [r, g, b] = hexToRgb(hex);
    const rN = r / 255, gN = g / 255, bN = b / 255;
    const max = Math.max(rN, gN, bN), min = Math.min(rN, gN, bN);
    let h = 0, s = 0, l = (max + min) / 2;

    if (max !== min) {
        const d = max - min;
        s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
        switch (max) {
            case rN: h = (gN - bN) / d + (gN < bN ? 6 : 0); break;
            case gN: h = (bN - rN) / d + 2; break;
            case bN: h = (rN - gN) / d + 4; break;
        }
        h /= 6;
    }

    // Se a cor estiver abaixo do piso de luminosidade, eleva no espaço HSL
    if (l < floorL) {
        const boostedL = Math.max(floorL, l * 1.35);
        const boostedS = Math.min(1, Math.max(0.45, s * 1.25));

        function hue2rgb(p, q, t) {
            let val = t;
            if (val < 0) val += 1;
            if (val > 1) val -= 1;
            if (val < 1/6) return p + (q - p) * 6 * val;
            if (val < 1/2) return q;
            if (val < 2/3) return p + (q - p) * (2/3 - val) * 6;
            return p;
        }

        const q = boostedL < 0.5 ? boostedL * (1 + boostedS) : boostedL + boostedS - boostedL * boostedS;
        const p = 2 * boostedL - q;
        const bR = Math.round(hue2rgb(p, q, h + 1/3) * 255);
        const bG = Math.round(hue2rgb(p, q, h) * 255);
        const bB = Math.round(hue2rgb(p, q, h - 1/3) * 255);
        return [bR, bG, bB];
    }

    return [r, g, b];
}

/**
 * Aplica a onda contínua suave de destaque ao revelar uma mídia na biblioteca (6px em 1.10s),
 * utilizando a cor temática real com piso de luminosidade adaptativo para garantir nitidez.
 * @param {HTMLElement} item - Card ou item alvo da biblioteca
 * @param {string|null} customColor - Cor hexadecimal opcional
 */
export function applyRevealPulse(item, customColor = null) {
    if (!item) return;

    let mediaColor = customColor;
    if (!mediaColor) {
        const extractor = window.libraryScrollIndex?.colorExtractor || window.libraryInstance?.scrollIndexTracker?.colorExtractor;
        const allVideos = STATE.allVideos || window.STATE?.allVideos || [];
        const allPhotos = STATE.allPhotos || window.STATE?.allPhotos || [];
        if (extractor) {
            mediaColor = extractor.getColor(item, allVideos, allPhotos);
        }
    }
    if (!mediaColor || mediaColor === "#64748b" || mediaColor === "#475569") {
        if (item.hasAttribute("data-video-id") || Boolean(item.dataset?.videoId)) {
            const vidId = parseInt(item.getAttribute("data-video-id") || item.dataset?.videoId, 10);
            const video = (STATE.allVideos || window.STATE?.allVideos || []).find(v => v.id === vidId);
            if (video?.palette_hex) {
                const extractor = window.libraryScrollIndex?.colorExtractor;
                const bestHex = extractor ? extractor.getBestPaletteColor(video.palette_hex) : null;
                if (bestHex) mediaColor = bestHex;
            }
        }
    }
    if (!mediaColor) {
        mediaColor = "#06b6d4";
    }

    // Garante contraste imediato usando o piso de luminosidade
    const [r, g, b] = calculateBoostedColor(mediaColor, 0.60);
    item.style.setProperty("--reveal-color-rgb", `${r}, ${g}, ${b}`);

    item.classList.remove("reveal-pulse");
    void item.offsetWidth;
    item.classList.add("reveal-pulse");

    if (item._revealPulseTimer) {
        clearTimeout(item._revealPulseTimer);
    }
    // Duração de 1.10s (1100ms) + 100ms de margem de transição suave
    item._revealPulseTimer = setTimeout(() => {
        item._revealPulseTimer = null;
        if (item && item.isConnected) {
            item.classList.remove("reveal-pulse");
            item.style.removeProperty("--reveal-color-rgb");
        }
    }, 1200);
}

/**
 * Calcula a distância perceptual Euclidiana ponderada entre duas cores hexadecimais.
 */
export function colorDistance(c1, c2) {
    const [r1, g1, b1] = hexToRgb(c1);
    const [r2, g2, b2] = hexToRgb(c2);
    const dr = r1 - r2;
    const dg = g1 - g2;
    const db = b1 - b2;
    return Math.sqrt(0.30 * dr * dr + 0.59 * dg * dg + 0.11 * db * db);
}

/**
 * Descreve o matiz, família e temperatura de cor de forma amigável para cinema e NLE.
 * @param {string} hex - Cor hexadecimal (ex: "#d97706")
 * @returns {{ name: string, family: string, temp: "quente"|"neutro"|"frio", hex: string }}
 */
export function getColorDescriptor(hex) {
    if (!hex || typeof hex !== "string") {
        return { name: "Neutro / Cinza", family: "neutral", temp: "neutro", hex: "#64748b" };
    }
    const [r, g, b] = hexToRgb(hex);
    const rN = r / 255, gN = g / 255, bN = b / 255;
    const max = Math.max(rN, gN, bN), min = Math.min(rN, gN, bN);
    const delta = max - min;
    let h = 0, s = max === 0 ? 0 : delta / max, v = max;

    if (delta !== 0) {
        if (max === rN) h = (gN - bN) / delta + (gN < bN ? 6 : 0);
        else if (max === gN) h = (bN - rN) / delta + 2;
        else h = (rN - gN) / delta + 4;
        h *= 60;
    }

    if (s < 0.16 || v < 0.16) {
        if (v < 0.22) return { name: "Sombra / Escuro", family: "dark", temp: "neutro", hex };
        if (v > 0.85 && s < 0.10) return { name: "Luz Clara / Branco", family: "light", temp: "neutro", hex };
        return { name: "Neutro / Monocromático", family: "neutral", temp: "neutro", hex };
    }

    let name = "Cor";
    let family = "other";
    let temp = "neutro";

    if (h >= 345 || h < 18) {
        name = "Rubi / Vermelho";
        family = "red";
        temp = "quente";
    } else if (h >= 18 && h < 48) {
        name = "Âmbar / Pôr do Sol";
        family = "amber";
        temp = "quente";
    } else if (h >= 48 && h < 72) {
        name = "Dourado / Amarelo";
        family = "gold";
        temp = "quente";
    } else if (h >= 72 && h < 165) {
        name = "Verde / Natureza";
        family = "green";
        temp = "neutro";
    } else if (h >= 165 && h < 205) {
        name = "Ciano / Céu Claro";
        family = "cyan";
        temp = "frio";
    } else if (h >= 205 && h < 265) {
        name = "Azul / Noite";
        family = "blue";
        temp = "frio";
    } else if (h >= 265 && h < 315) {
        name = "Violeta / Púrpura";
        family = "violet";
        temp = "frio";
    } else {
        name = "Carmim / Rosa";
        family = "magenta";
        temp = "quente";
    }

    return { name, family, temp, hex };
}

if (typeof window !== "undefined") {
    window.hexToRgb = hexToRgb;
    window.calculateBoostedColor = calculateBoostedColor;
    window.applyRevealPulse = applyRevealPulse;
    window.colorDistance = colorDistance;
    window.getColorDescriptor = getColorDescriptor;
    window.coalesceColorBlocks = coalesceColorBlocks;
}

/**
 * Coalesce itens adjacentes que compartilham cores similares em blocos contíguos de cena.
 */
export function coalesceColorBlocks(itemsWithColors) {
    if (!itemsWithColors || itemsWithColors.length === 0) return [];

    const blocks = [];
    let currentBlock = {
        color: itemsWithColors[0].color,
        count: 1,
        startIndex: 0,
        endIndex: 0,
        items: [itemsWithColors[0]]
    };

    for (let i = 1; i < itemsWithColors.length; i++) {
        const curr = itemsWithColors[i];
        const dist = colorDistance(currentBlock.color, curr.color);
        // Tolerância de proximidade cromática para agrupar na mesma cena
        if (dist <= 52) {
            currentBlock.count++;
            currentBlock.endIndex = i;
            currentBlock.items.push(curr);
        } else {
            blocks.push(currentBlock);
            currentBlock = {
                color: curr.color,
                count: 1,
                startIndex: i,
                endIndex: i,
                items: [curr]
            };
        }
    }
    blocks.push(currentBlock);

    // Suavização de ruído: se um micro-bloco de 1 clipe estiver entre dois blocos com cor similar, mescla
    if (blocks.length >= 3) {
        for (let i = 1; i < blocks.length - 1; i++) {
            if (blocks[i].count <= 1 && colorDistance(blocks[i - 1].color, blocks[i + 1].color) < 36) {
                blocks[i - 1].count += blocks[i].count + blocks[i + 1].count;
                blocks[i - 1].endIndex = blocks[i + 1].endIndex;
                blocks.splice(i, 2);
                i--;
            }
        }
    }

    return blocks;
}

/**
 * Calcula cor complementar no espaço RGB para iluminação de contraste reativo.
 */
function getComplementaryColor(hex) {
    if (!hex || typeof hex !== "string" || !hex.startsWith("#")) return "#38bdf8";
    const clean = hex.replace("#", "");
    const val = parseInt(clean.length === 3 ? clean.split("").map(c => c + c).join("") : clean, 16) || 0;
    const r = (val >> 16) & 255;
    const g = (val >> 8) & 255;
    const b = val & 255;
    const cr = 255 - r;
    const cg = 255 - g;
    const cb = 255 - b;
    return `#${((1 << 24) + (cr << 16) + (cg << 8) + cb).toString(16).slice(1)}`;
}

/**
 * Motor de Índice Temático Inteligente e Pré-visualização ao passar o mouse na barra de rolagem (Scroll Peeker).
 */
export class LibraryScrollIndexTracker {
    constructor() {
        this.scrollContainer = null;
        this.tooltipEl = null;
        this.dom = null;
        this.dwellTimer = null;
        this.splitterDismissTimer = null;
        this.splitterDismissDelay = 600; // Tolerância para retorno ao índice ao passar pelo divisor (splitter)
        this.lastHoverEvent = null;
        this.currentTargetItem = null;
        this.isPointerDownOnGutter = false;
        this.resizeObserver = null;
        
        // Rastreamento de velocidade adaptativa e animação fluida (rAF)
        this.lastPointerX = null;
        this.lastPointerY = null;
        this.lastPointerTime = null;
        this.currentVelocity = 0; // Velocidade escalar suavizada em px/ms
        this.velocityX = 0; // deltaX / deltaTime em px/ms
        this.velocityY = 0; // deltaY / deltaTime em px/ms
        this.targetRatio = 0; // Razão alvo [0, 1] para interpolação
        this.currentRatio = 0; // Razão atual amortecida [0, 1] em exibição
        this.lastRawRatio = null; // Última razão física direta calculada
        this.videoScrubTime = null; // Posição em segundos de frame no vídeo sob o cursor
        this.rafId = null; // Identificador do laço requestAnimationFrame
        this._isTracking = false;
        this.activeTabId = null;

        this.isEnabled = localStorage.getItem("library_scroll_index_enabled") !== "false";
        this.dwellDelay = parseInt(localStorage.getItem("library_scroll_index_dwell") || "1000", 10);
        this.thumbWidth = Math.max(80, Math.min(320, parseInt(localStorage.getItem("library_scroll_preview_thumb_width") || "128", 10)));

        // Supressão do card após clique (permanece oculto até o próximo movimento intencional do mouse)
        this._suppressedUntilMove = false;
        this._suppressedOriginX = null;
        this._suppressedOriginY = null;

        // Fita Cromática (Scene Color Minimap) e Cursor Seletor Definitivo
        this.colorExtractor = new MediaColorExtractor();
        this.isRibbonEnabled = localStorage.getItem("library_scroll_color_ribbon_enabled") !== "false";
        this.ribbonStyle = localStorage.getItem("library_scroll_color_ribbon_style") || "blocks";
        this.ribbonCanvas = null;
        this.ribbonCtx = null;
        this.cursorEl = null;
        this._currentRibbonItemsWithColors = [];
        this._ribbonRafId = null;
        this.containerObserver = null;
        this.containerResizeObserver = null;
        this._stateEventsBound = false;

        this.activeWindow = null;
        this.activeDoc = null;

        this._onPointerMove = (e) => this.handlePointerMove(e);
        this._onPointerDown = (e) => this.handlePointerDown(e);
        this._onPointerLeave = () => this.handlePointerLeave();
        this._onPointerUp = () => this.handlePointerUp();
        this._onWheel = (e) => this.handleWheel(e);
        this._onResize = () => {
            this.hide();
            this.requestRibbonRedraw();
        };

        this.init();
    }

    get win() {
        return this.activeWindow || window;
    }

    init() {
        this.attachToWindow(window);
        this.bindSettings();
        if (typeof window !== "undefined") {
            window.libraryScrollIndex = this;
        }
    }

    attachToWindow(win = window) {
        if (!win || !win.document) return;

        if (this.resizeObserver) {
            try {
                this.resizeObserver.disconnect();
            } catch (err) {
                console.warn("[LibraryScrollIndexTracker] Erro ao desconectar ResizeObserver anterior:", err);
            }
            this.resizeObserver = null;
        }

        if (this.containerObserver) {
            try { this.containerObserver.disconnect(); } catch (err) {}
            this.containerObserver = null;
        }

        if (this.containerResizeObserver) {
            try { this.containerResizeObserver.disconnect(); } catch (err) {}
            this.containerResizeObserver = null;
        }

        // Se já estava anexado a uma janela anterior, remove listeners antigos
        if (this.activeDoc && this.activeWindow) {
            try {
                this.activeDoc.removeEventListener("pointermove", this._onPointerMove);
                this.activeDoc.removeEventListener("pointerleave", this._onPointerLeave);
                this.activeDoc.removeEventListener("pointerdown", this._onPointerDown);
                this.activeWindow.removeEventListener("pointerup", this._onPointerUp);
                this.activeWindow.removeEventListener("wheel", this._onWheel);
                this.activeWindow.removeEventListener("resize", this._onResize);
            } catch (err) {
                console.warn("[LibraryScrollIndexTracker] Erro ao remover listeners anteriores:", err);
            }
        }

        this.activeWindow = win;
        this.activeDoc = win.document;
        this.scrollContainer = null;
        this.ribbonCanvas = null;
        this.ribbonCtx = null;
        this.hide();

        this.ensureTooltipElement();
        this.ensureRibbonElement();
        this.ensureCursorElement();
        this.bindSettings();

        const container = this.getScrollContainer();
        if (container) {
            if (!container._ribbonScrollAttached) {
                container._ribbonScrollAttached = true;
                container.addEventListener("scroll", () => {
                    this.updateCursorPosition();
                }, { passive: true });
            }
            if (typeof MutationObserver !== "undefined") {
                this.containerObserver = new MutationObserver(() => {
                    this.requestRibbonRedraw();
                });
                this.containerObserver.observe(container, {
                    childList: true,
                    subtree: true,
                    attributes: true,
                    attributeFilter: ["style", "hidden"]
                });
            }
            if (typeof ResizeObserver !== "undefined") {
                this.containerResizeObserver = new ResizeObserver(() => {
                    this.requestRibbonRedraw();
                });
                this.containerResizeObserver.observe(container);
            }
        }

        if (!this._stateEventsBound && typeof STATE !== "undefined" && typeof STATE.on === "function") {
            this._stateEventsBound = true;
            STATE.on("videosUpdated", () => {
                this.colorExtractor?.initForProject();
                this.requestRibbonRedraw();
            });
            STATE.on("photosUpdated", () => {
                this.colorExtractor?.initForProject();
                this.requestRibbonRedraw();
            });
            STATE.on("projectLoaded", (proj) => {
                this.colorExtractor?.initForProject(proj?.id);
                this.requestRibbonRedraw();
            });
            STATE.on("projectChanged", (projId) => {
                this.colorExtractor?.initForProject(projId);
                this.requestRibbonRedraw();
            });
            STATE.on("videoThumbnailUpdated", ({ videoId, video }) => {
                if (this.colorExtractor) {
                    this.colorExtractor.invalidateMedia("vid", videoId);
                    if (video && video.palette_hex) {
                        const best = this.colorExtractor.getBestPaletteColor(video.palette_hex);
                        if (best) this.colorExtractor.cache.set(`vid_${videoId}`, best);
                    }
                }
                this.requestRibbonRedraw();
            });
        }

        this.activeDoc.addEventListener("pointermove", this._onPointerMove);
        this.activeDoc.addEventListener("pointerleave", this._onPointerLeave);
        this.activeDoc.addEventListener("pointerdown", this._onPointerDown);
        this.activeWindow.addEventListener("pointerup", this._onPointerUp);
        this.activeWindow.addEventListener("wheel", this._onWheel, { passive: false });
        this.activeWindow.addEventListener("resize", this._onResize);

        this.requestRibbonRedraw();
        setTimeout(() => this.requestRibbonRedraw(), 100);
        setTimeout(() => this.requestRibbonRedraw(), 450);
        setTimeout(() => this.requestRibbonRedraw(), 1200);
    }

    ensureRibbonElement() {
        const doc = this.activeDoc || document;
        let canvas = doc.getElementById("library-scroll-color-ribbon");
        const container = this.getScrollContainer();
        const sidebarLeft = doc.getElementById("sidebar-left");
        const parent = sidebarLeft || container?.parentElement || doc.body;

        if (!canvas) {
            canvas = doc.createElement("canvas");
            canvas.id = "library-scroll-color-ribbon";
            canvas.className = "library-scroll-color-ribbon";
            parent.appendChild(canvas);
        } else {
            if (!canvas.classList.contains("library-scroll-color-ribbon")) {
                canvas.classList.add("library-scroll-color-ribbon");
            }
            if (canvas.parentElement !== parent) {
                parent.appendChild(canvas);
            }
        }

        this.ribbonCanvas = canvas;
        this.ribbonCtx = canvas.getContext("2d");
        return canvas;
    }

    ensureCursorElement() {
        const doc = this.activeDoc || document;
        let cursor = doc.getElementById("library-scroll-ribbon-cursor");
        const sidebarLeft = doc.getElementById("sidebar-left");
        const container = this.getScrollContainer();
        const parent = sidebarLeft || container?.parentElement || doc.body;

        if (!cursor) {
            cursor = doc.createElement("div");
            cursor.id = "library-scroll-ribbon-cursor";
            cursor.className = "library-scroll-ribbon-cursor";
            cursor.title = "Arrastar ou navegar pela Fita Cromática";
            parent.appendChild(cursor);

            let isDragging = false;
            let startY = 0;
            let startScrollTop = 0;

            cursor.addEventListener("pointerdown", (e) => {
                e.stopPropagation();
                e.preventDefault();
                isDragging = true;
                this.isPointerDownOnGutter = true;
                this.suppressUntilMove(e.clientX, e.clientY);
                startY = e.clientY;
                const c = this.getScrollContainer();
                startScrollTop = c ? c.scrollTop : 0;
                try { cursor.setPointerCapture(e.pointerId); } catch (_) {}
                cursor.classList.add("active-dragging");
            });

            cursor.addEventListener("pointermove", (e) => {
                if (!isDragging) return;
                e.stopPropagation();
                e.preventDefault();
                const c = this.getScrollContainer();
                if (!c) return;
                const cRect = c.getBoundingClientRect();
                const ribbonH = Math.max(20, cRect.height);
                const thumbH = parseFloat(cursor.style.height) || 20;
                const trackTravel = Math.max(1, ribbonH - thumbH);
                const maxScroll = Math.max(1, c.scrollHeight - c.clientHeight);
                const dy = e.clientY - startY;
                c.scrollTop = Math.max(0, Math.min(maxScroll, startScrollTop + (dy / trackTravel) * maxScroll));
                this.updateCursorPosition();
            });

            const stopDrag = (e) => {
                if (!isDragging) return;
                isDragging = false;
                this.isPointerDownOnGutter = false;
                cursor.classList.remove("active-dragging");
                try { cursor.releasePointerCapture(e.pointerId); } catch (_) {}
            };

            cursor.addEventListener("pointerup", stopDrag);
            cursor.addEventListener("pointercancel", stopDrag);
        } else {
            if (!cursor.classList.contains("library-scroll-ribbon-cursor")) {
                cursor.classList.add("library-scroll-ribbon-cursor");
            }
            if (cursor.parentElement !== parent) {
                parent.appendChild(cursor);
            }
        }

        this.cursorEl = cursor;
        return cursor;
    }

    getColorAtRatio(ratio) {
        const items = this._currentRibbonItemsWithColors;
        if (!items || items.length === 0) return "#38bdf8";
        const idx = Math.max(0, Math.min(items.length - 1, Math.round(ratio * (items.length - 1))));
        return items[idx]?.color || "#38bdf8";
    }

    updateCursorPosition() {
        const doc = this.activeDoc || document;
        const container = this.getScrollContainer();
        const sidebarLeft = doc.getElementById("sidebar-left");

        if (!this.isRibbonEnabled || this.ribbonStyle === "off" || !container) {
            if (this.cursorEl) this.cursorEl.style.display = "none";
            return;
        }

        const activeTab = doc.querySelector("#sidebar-left .tab-content.active")?.id;
        if (activeTab !== "tab-media" && activeTab !== "tab-videos" && activeTab !== "tab-photos") {
            if (this.cursorEl) this.cursorEl.style.display = "none";
            return;
        }

        if (container.scrollHeight <= container.clientHeight + 8) {
            if (this.cursorEl) this.cursorEl.style.display = "none";
            return;
        }

        this.ensureCursorElement();
        if (!this.cursorEl) return;

        const cRect = container.getBoundingClientRect();
        const pRect = (sidebarLeft || container).getBoundingClientRect();
        const topOffset = Math.max(0, cRect.top - pRect.top);
        const ribbonHeight = Math.max(20, cRect.height);
        const scrollHeight = container.scrollHeight;
        const clientHeight = container.clientHeight;

        const thumbHeight = Math.max(20, Math.min(ribbonHeight, (clientHeight / scrollHeight) * ribbonHeight));
        const maxScroll = Math.max(1, scrollHeight - clientHeight);
        const scrollRatio = Math.max(0, Math.min(1, container.scrollTop / maxScroll));
        const thumbTop = topOffset + scrollRatio * (ribbonHeight - thumbHeight);

        this.cursorEl.style.display = "block";
        this.cursorEl.style.top = `${Math.round(thumbTop)}px`;
        this.cursorEl.style.height = `${Math.round(thumbHeight)}px`;

        const currentColor = this.getColorAtRatio(scrollRatio);
        this.cursorEl.style.setProperty("--cursor-color", currentColor);
    }

    requestRibbonRedraw() {
        if (this._ribbonRafId) return;
        const win = this.activeWindow || window;
        this._ribbonRafId = win.requestAnimationFrame(() => {
            this._ribbonRafId = null;
            this.renderColorRibbon();
        });
    }

    renderColorRibbon() {
        const doc = this.activeDoc || document;
        const sidebarLeft = doc.getElementById("sidebar-left");

        if (!this.isRibbonEnabled || this.ribbonStyle === "off") {
            if (this.ribbonCanvas) this.ribbonCanvas.style.display = "none";
            if (this.cursorEl) this.cursorEl.style.display = "none";
            sidebarLeft?.classList.remove("has-color-ribbon");
            return;
        }

        const container = this.getScrollContainer();
        if (!container) return;

        const activeTab = doc.querySelector("#sidebar-left .tab-content.active")?.id;
        if (activeTab !== "tab-media" && activeTab !== "tab-videos" && activeTab !== "tab-photos") {
            if (this.ribbonCanvas) this.ribbonCanvas.style.display = "none";
            if (this.cursorEl) this.cursorEl.style.display = "none";
            sidebarLeft?.classList.remove("has-color-ribbon");
            return;
        }

        const activeTabEl = doc.getElementById(activeTab);
        if (!activeTabEl) return;

        // Garante que blocos pendentes entraram no DOM antes de indexar e desenhar a fita
        if (typeof flushAllPendingChunks === "function") {
            flushAllPendingChunks(activeTabEl);
        }

        // Se a lista não tiver overflow ou não tiver itens visíveis
        if (container.scrollHeight <= container.clientHeight + 8) {
            if (this.ribbonCanvas) this.ribbonCanvas.style.display = "none";
            if (this.cursorEl) this.cursorEl.style.display = "none";
            sidebarLeft?.classList.remove("has-color-ribbon");
            return;
        }

        const items = Array.from(activeTabEl.querySelectorAll(".tree-folder-header, .tree-file-item, .media-card, .gallery-item, .gallery-sticky-header"))
            .filter(el => el.offsetParent !== null);
        if (items.length === 0) {
            if (this.ribbonCanvas) this.ribbonCanvas.style.display = "none";
            if (this.cursorEl) this.cursorEl.style.display = "none";
            sidebarLeft?.classList.remove("has-color-ribbon");
            return;
        }

        this.ensureRibbonElement();
        if (!this.ribbonCanvas || !this.ribbonCtx) return;

        sidebarLeft?.classList.add("has-color-ribbon");

        const cRect = container.getBoundingClientRect();
        const pRect = (sidebarLeft || container).getBoundingClientRect();
        const topOffset = Math.max(0, cRect.top - pRect.top);
        const height = Math.max(20, cRect.height);
        const width = 6; // 6px largura base (1.5x de 4px)

        this.ribbonCanvas.style.display = "block";
        this.ribbonCanvas.style.top = `${Math.round(topOffset)}px`;
        this.ribbonCanvas.style.height = `${Math.round(height)}px`;

        const dpr = (this.activeWindow || window).devicePixelRatio || 1;
        const targetW = Math.round(width * dpr);
        const targetH = Math.round(height * dpr);

        if (this.ribbonCanvas.width !== targetW || this.ribbonCanvas.height !== targetH) {
            this.ribbonCanvas.width = targetW;
            this.ribbonCanvas.height = targetH;
        }

        const ctx = this.ribbonCtx;
        ctx.save();
        ctx.scale(dpr, dpr);
        ctx.clearRect(0, 0, width, height);

        const allVideos = STATE.allVideos || [];
        const allPhotos = STATE.allPhotos || [];
        const itemsWithColors = items.map((item, idx) => ({
            index: idx,
            item,
            color: this.colorExtractor.getColor(item, allVideos, allPhotos)
        }));
        this._currentRibbonItemsWithColors = itemsWithColors;

        if (this.ribbonStyle === "gradient") {
            // Modo Gradiente Contínuo
            const grad = ctx.createLinearGradient(0, 0, 0, height);
            const total = itemsWithColors.length;
            const maxStops = Math.min(total, 32);
            const step = Math.max(1, Math.floor(total / maxStops));
            for (let i = 0; i < total; i += step) {
                const ratio = i / (total - 1 || 1);
                grad.addColorStop(Math.max(0, Math.min(1, ratio)), itemsWithColors[i].color);
            }
            grad.addColorStop(1, itemsWithColors[total - 1].color);
            ctx.fillStyle = grad;
            ctx.fillRect(0, 0, width, height);
        } else {
            // Modo Blocos de Cena (Padrão com indexação vetorial estrita e proporcional)
            const blocks = coalesceColorBlocks(itemsWithColors);
            const totalCount = itemsWithColors.length;

            blocks.forEach((block, bIdx) => {
                const yStart = (block.startIndex / totalCount) * height;
                const yEnd = ((block.endIndex + 1) / totalCount) * height;
                const blockH = Math.max(1, yEnd - yStart);
                ctx.fillStyle = block.color;
                ctx.fillRect(0, yStart, width, blockH);

                if (bIdx > 0 && (yEnd - yStart) > 3) {
                    ctx.fillStyle = "rgba(0, 0, 0, 0.4)";
                    ctx.fillRect(0, yStart, width, 1);
                }
            });
        }

        ctx.restore();
        this.updateCursorPosition();
    }

    getScrollContainer() {
        if (this.scrollContainer && this.scrollContainer.isConnected) {
            return this.scrollContainer;
        }
        let container = (this.activeDoc || document).querySelector("#sidebar-left .sidebar-content.scrollable");
        if (!container && typeof document !== "undefined") {
            container = document.querySelector("#sidebar-left .sidebar-content.scrollable");
        }
        if (!container && window.popoutWindows && window.popoutWindows["sidebar-left"] && !window.popoutWindows["sidebar-left"].closed) {
            container = window.popoutWindows["sidebar-left"].document?.querySelector("#sidebar-left .sidebar-content.scrollable");
        }
        this.scrollContainer = container || null;
        return this.scrollContainer;
    }

    ensureTooltipElement() {
        const doc = this.activeDoc || document;
        let el = doc.getElementById("library-scroll-index-tooltip");
        if (!el) {
            el = doc.createElement("div");
            el.id = "library-scroll-index-tooltip";
            doc.body.appendChild(el);
        }
        el.style.setProperty("--scroll-thumb-width", `${this.thumbWidth}px`);
        if (!el.querySelector(".scroll-index-thumb-badge") || el.querySelector(".scroll-index-meta")) {
            el.innerHTML = `
                <div class="scroll-index-top">
                    <div class="scroll-index-thumb-wrapper">
                        <img class="scroll-index-thumb" src="" alt="" style="display:none;">
                        <i class="fa-solid fa-photo-film scroll-index-icon"></i>
                        <div class="scroll-index-thumb-badge" style="display:none;">0:00</div>
                        <div class="scroll-index-thumb-progress" style="display:none;"><div class="scroll-index-thumb-progress-bar"></div></div>
                    </div>
                </div>
                <div class="scroll-index-details">
                    <div class="scroll-index-folder"><i class="fa-solid fa-folder"></i> <span>Biblioteca</span></div>
                    <div class="scroll-index-title">Título da Mídia</div>
                    <div class="scroll-index-sub">
                        <span class="scroll-index-badge tag-interview">Fala</span>
                        <span class="scroll-index-duration"></span>
                    </div>
                    <div class="scroll-index-summary"></div>
                    <div class="scroll-index-tags-row"></div>
                    <div class="scroll-index-footer">
                        <span class="scroll-index-pos">Item 1 de 1</span>
                        <span class="scroll-index-hint" style="color: var(--text-muted); opacity: 0.7;">Shift+Wheel: Zoom • Clique: Ir</span>
                    </div>
                </div>
            `;
        }
        this.tooltipEl = el;
        this.dom = {
            thumbWrapper: el.querySelector(".scroll-index-thumb-wrapper"),
            thumbImg: el.querySelector(".scroll-index-thumb"),
            thumbIcon: el.querySelector(".scroll-index-icon"),
            thumbBadge: el.querySelector(".scroll-index-thumb-badge"),
            thumbProgress: el.querySelector(".scroll-index-thumb-progress"),
            thumbProgressBar: el.querySelector(".scroll-index-thumb-progress-bar"),
            detailsBox: el.querySelector(".scroll-index-details"),
            folderSpan: el.querySelector(".scroll-index-folder span"),
            folderIcon: el.querySelector(".scroll-index-folder i"),
            titleEl: el.querySelector(".scroll-index-title"),
            badgeEl: el.querySelector(".scroll-index-badge"),
            durationEl: el.querySelector(".scroll-index-duration"),
            summaryEl: el.querySelector(".scroll-index-summary"),
            tagsRow: el.querySelector(".scroll-index-tags-row"),
            posEl: el.querySelector(".scroll-index-pos")
        };

        if (!this.resizeObserver && typeof ResizeObserver !== "undefined") {
            this.resizeObserver = new ResizeObserver(() => {
                if (this.tooltipEl && this.tooltipEl.classList.contains("visible") && this.lastHoverEvent) {
                    const container = this.getScrollContainer();
                    if (container) {
                        this.positionTooltip(this.lastHoverEvent, container.getBoundingClientRect());
                    }
                }
            });
            this.resizeObserver.observe(this.tooltipEl);
        }

        if (!el._hasScrollIndexWheel) {
            el._hasScrollIndexWheel = true;
            el.addEventListener("wheel", this._onWheel, { passive: false });
        }

        return el;
    }

    createTooltipElement() {
        return this.ensureTooltipElement();
    }

    isAnyModalOpen() {
        return isAnyModalOpen(this.activeDoc || document);
    }

    isPointerOnIndex(e) {
        if (!this.isEnabled || this._suppressedUntilMove) return false;
        if (!e) return false;

        const doc = this.activeDoc || document;
        if (this.isAnyModalOpen() || doc.querySelector(".custom-context-menu")) return false;

        const container = this.getScrollContainer();
        if (!container) return false;

        let hitEl = null;
        try {
            hitEl = doc.elementFromPoint(e.clientX, e.clientY);
        } catch (err) {}

        const isOnSplitter = Boolean(
            (e.target?.closest && e.target.closest(".panel-splitter, .panel-splitter-v, [class*='splitter-']")) ||
            (hitEl?.closest && hitEl.closest(".panel-splitter, .panel-splitter-v, [class*='splitter-']"))
        );
        if (isOnSplitter) return false;

        const activeTab = doc.querySelector("#sidebar-left .tab-content.active")?.id;
        if (activeTab !== "tab-media" && activeTab !== "tab-videos" && activeTab !== "tab-photos") {
            return false;
        }

        // Se a lista não tiver barra de rolagem (overflow), não há índice ativo
        if (container.scrollHeight <= container.clientHeight + 8) {
            return false;
        }

        // 1. Hover sobre o tooltip do índice
        if (this.tooltipEl && this.tooltipEl.classList.contains("visible")) {
            if (e.target && this.tooltipEl.contains(e.target)) {
                return true;
            }
            const tRect = this.tooltipEl.getBoundingClientRect();
            if (
                e.clientX >= tRect.left - 2 && e.clientX <= tRect.right + 6 &&
                e.clientY >= tRect.top - 6 && e.clientY <= tRect.bottom + 6
            ) {
                return true;
            }
        }

        // 2. Hover sobre a calha de rolagem (gutter do índice)
        const rect = container.getBoundingClientRect();
        const isInsideGutter = (
            e.clientX >= rect.right - 20 && e.clientX <= rect.right + 2 &&
            e.clientY >= rect.top && e.clientY <= rect.bottom
        );
        if (isInsideGutter) {
            return true;
        }

        return false;
    }

    handlePointerMove(e) {
        const doc = this.activeDoc || document;
        if (!this.isEnabled || doc.querySelector(".custom-context-menu")) {
            this.hide();
            return;
        }

        // Se estiver temporariamente suprimido por clique no índice, só reativa quando houver movimento real
        if (this._suppressedUntilMove) {
            const originX = this._suppressedOriginX ?? e.clientX;
            const originY = this._suppressedOriginY ?? e.clientY;
            const dist = Math.hypot(e.clientX - originX, e.clientY - originY);
            // Tolerância de 4px para ignorar micro-tremores de hardware ao soltar o botão
            if (dist > 4) {
                this._suppressedUntilMove = false;
                this._suppressedOriginX = null;
                this._suppressedOriginY = null;
            } else {
                return;
            }
        }

        // Não exibe nem rastreia se qualquer modal ou overlay estiver aberto ou se o workspace estiver sendo redimensionado
        if (this.isAnyModalOpen() || doc.body.classList.contains("layout-resizing") || doc.querySelector(".splitter-drag-overlay")) {
            this.hide();
            return;
        }

        const container = this.getScrollContainer();
        if (!container) {
            this.hide();
            return;
        }

        // Apenas ativo se estiver na aba de Vídeos ou Fotos
        const activeTab = doc.querySelector("#sidebar-left .tab-content.active")?.id;
        if (activeTab !== "tab-media" && activeTab !== "tab-videos" && activeTab !== "tab-photos") {
            this.hide();
            return;
        }

        // Verifica se a lista tem barra de rolagem (overflow)
        if (container.scrollHeight <= container.clientHeight + 8) {
            this.hide();
            return;
        }

        let hitEl = null;
        try {
            hitEl = doc.elementFromPoint(e.clientX, e.clientY);
        } catch (err) {}

        const isOnSplitter = Boolean(
            (e.target?.closest && e.target.closest(".panel-splitter, .panel-splitter-v, [class*='splitter-']")) ||
            (hitEl?.closest && hitEl.closest(".panel-splitter, .panel-splitter-v, [class*='splitter-']"))
        );

        // Se o cursor estiver sobre o splitter (divisor de janelas)
        if (isOnSplitter) {
            // Se o card já estava visível pelo hover no índice, inicia tolerância de ~600ms
            // para permitir que o editor volte ao índice caso não deseje o splitter.
            if (this.tooltipEl && this.tooltipEl.classList.contains("visible")) {
                if (!this.splitterDismissTimer) {
                    this.splitterDismissTimer = setTimeout(() => {
                        this.hide();
                        this.splitterDismissTimer = null;
                    }, this.splitterDismissDelay);
                }
            }
            return;
        }

        // Se retornou ao índice ou outra área, cancela timer de fechamento do splitter
        if (this.splitterDismissTimer) {
            clearTimeout(this.splitterDismissTimer);
            this.splitterDismissTimer = null;
        }

        const rect = container.getBoundingClientRect();
        // Área da calha da barra (últimos 20px da borda direita da lista, sem invadir o divisor)
        const isInsideGutter = (
            e.clientX >= rect.right - 20 && e.clientX <= rect.right + 2 &&
            e.clientY >= rect.top && e.clientY <= rect.bottom
        );

        let isInsideTooltip = false;
        if (this.tooltipEl && this.tooltipEl.classList.contains("visible")) {
            if (e.target && this.tooltipEl.contains(e.target)) {
                isInsideTooltip = true;
            } else {
                const tRect = this.tooltipEl.getBoundingClientRect();
                isInsideTooltip = (
                    e.clientX >= tRect.left - 2 && e.clientX <= tRect.right + 6 &&
                    e.clientY >= tRect.top - 6 && e.clientY <= tRect.bottom + 6
                );
            }
        }

        if (isInsideGutter && this.ribbonCanvas) {
            this.ribbonCanvas.classList.add("active-tracking");
        } else if (!isInsideTooltip && this.ribbonCanvas) {
            this.ribbonCanvas.classList.remove("active-tracking");
        }

        if (!isInsideGutter && !isInsideTooltip) {
            this.hide();
            return;
        }

        // Garante que todos os blocos da árvore de mídia estão materializados no DOM
        if (typeof flushAllPendingChunks === "function") {
            flushAllPendingChunks(container.querySelector("#media-tree-list") || doc.getElementById("media-tree-list") || doc.getElementById(activeTab));
        }

        // Verificação de hit-test no DOM quando na calha
        if (!hitEl || (!container.contains(hitEl) && hitEl !== container && !hitEl.closest("#sidebar-left"))) {
            this.hide();
            return;
        }
        if (hitEl.closest(".modal-overlay, #timeline-alternatives-popup, #timeline-alternatives-backdrop, #modal-timeline-help, #modal-edit-marker, .custom-context-menu")) {
            this.hide();
            return;
        }

        // 1. Rastreamento e cálculo de velocidade (deltaX / deltaTime, deltaY / deltaTime)
        const now = (this.win?.performance || performance).now();
        const dt = this.lastPointerTime ? Math.max(1, now - this.lastPointerTime) : 16;
        const dx = this.lastPointerX !== null ? (e.clientX - this.lastPointerX) : 0;
        const dy = this.lastPointerY !== null ? (e.clientY - this.lastPointerY) : 0;

        const instSpeed = Math.hypot(dx, dy) / dt; // px/ms
        this.velocityX = dx / dt;
        this.velocityY = dy / dt;
        // Suavização exponencial da velocidade (60% histórico, 40% novo)
        this.currentVelocity = this.currentVelocity * 0.6 + instSpeed * 0.4;

        this.lastPointerX = e.clientX;
        this.lastPointerY = e.clientY;
        this.lastPointerTime = now;
        this.lastHoverEvent = e;
        this.activeTabId = activeTab;

        // Se o mouse estiver sobre o tooltip, mantém travado no item e permite scrubbing fino de vídeo com deltaX
        if (isInsideTooltip) {
            if (this.currentTargetItem && this.currentTargetItem.hasAttribute("data-video-id")) {
                const vidId = parseInt(this.currentTargetItem.getAttribute("data-video-id"), 10);
                const video = (STATE.allVideos || []).find(v => v.id === vidId);
                if (video && video.duration > 0) {
                    const absVx = Math.abs(this.velocityX);
                    let scrubScale = 1.0;
                    if (absVx < 0.25) {
                        scrubScale = Math.max(0.15, absVx / 0.35); // Busca lenta/fina: redução proporcional
                    } else if (absVx > 0.8) {
                        scrubScale = Math.min(3.0, 1.0 + (absVx - 0.8) * 1.5); // Busca rápida: saltos maiores
                    }
                    const timeDelta = (dx / 120) * video.duration * scrubScale;
                    if (this.videoScrubTime === null) {
                        this.videoScrubTime = 0;
                    }
                    this.videoScrubTime = Math.max(0, Math.min(video.duration, this.videoScrubTime + timeDelta));
                    this.scheduleRafUpdate(activeTab);
                }
            }
            return;
        }

        // Ao navegar pela calha, limpa qualquer estado de scrub interno do tooltip
        if (this.videoScrubTime !== null) {
            this.videoScrubTime = null;
        }

        // Navegação na calha do índice
        const rawPhysicalRatio = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));

        // Arraste com o ponteiro pressionado na calha: sem amortecimento, 100% imediato
        if (this.isPointerDownOnGutter) {
            this.targetRatio = rawPhysicalRatio;
            this.currentRatio = rawPhysicalRatio;
            this.lastRawRatio = rawPhysicalRatio;
            this.updateAtRatio(rawPhysicalRatio, e, activeTab);
            if (this.currentTargetItem) {
                this.navigateToItem(this.currentTargetItem, false);
            } else {
                const targetScrollTop = rawPhysicalRatio * (container.scrollHeight - container.clientHeight);
                container.scrollTop = targetScrollTop;
            }
            return;
        }

        // Primeiro toque na calha: ancoragem direta sem salto
        if (!this._isTracking) {
            this._isTracking = true;
            this.targetRatio = rawPhysicalRatio;
            this.currentRatio = rawPhysicalRatio;
            this.lastRawRatio = rawPhysicalRatio;
            this.updateAtRatio(rawPhysicalRatio, e, activeTab);
            return;
        }

        const rawDeltaRatio = rawPhysicalRatio - (this.lastRawRatio !== null ? this.lastRawRatio : rawPhysicalRatio);
        this.lastRawRatio = rawPhysicalRatio;

        // Velocidade Adaptativa:
        // A coordenada física direta sob o cursor é a meta exata (targetRatio).
        // O amortecimento (lerp adaptativo no rAF) desacelera o avanço em velocidade baixa para busca fina,
        // e salta instantaneamente em velocidade alta para varredura rápida.
        this.targetRatio = rawPhysicalRatio;

        this.scheduleRafUpdate(activeTab);
    }

    scheduleRafUpdate(activeTab) {
        this.activeTabId = activeTab;
        if (!this.rafId) {
            this.rafId = this.win.requestAnimationFrame(() => this.onRafStep());
        }
    }

    onRafStep() {
        this.rafId = null;
        if (this._suppressedUntilMove) {
            return;
        }
        if (!this._isTracking && !this.tooltipEl?.classList.contains("visible")) {
            return;
        }

        const now = (this.win?.performance || performance).now();
        // Se o mouse parou de se mover, desacelera suavemente a velocidade
        if (this.lastPointerTime && (now - this.lastPointerTime > 45)) {
            this.currentVelocity *= 0.82;
        }

        const diff = this.targetRatio - this.currentRatio;

        // Fator de amortecimento (lerp alpha adaptativo):
        // Velocidade baixa: amortecimento forte (alpha 0.08 a 0.16) para navegação minuciosa frame a frame
        // Velocidade média: alpha 0.18 a 0.50
        // Velocidade alta: alpha 0.65 a 0.90 para saltos e varredura rápida
        let alpha;
        if (this.currentVelocity < 0.25) {
            const t = Math.max(0, Math.min(1, this.currentVelocity / 0.25));
            alpha = 0.08 + t * 0.08;
        } else if (this.currentVelocity >= 0.8) {
            const t = Math.min(1, (this.currentVelocity - 0.8) / 1.5);
            alpha = 0.65 + t * 0.25;
        } else {
            const t = (this.currentVelocity - 0.25) / 0.55;
            alpha = 0.18 + t * 0.42;
        }

        const absDiff = Math.abs(diff);
        if (absDiff > 0.0002) {
            this.currentRatio += diff * alpha;
        } else {
            this.currentRatio = this.targetRatio;
        }

        // Renderiza no DOM via updateAtRatio com ratio suavizado
        if (this.lastHoverEvent && this.activeTabId) {
            this.updateAtRatio(this.currentRatio, this.lastHoverEvent, this.activeTabId);
        }

        // Mantém o laço ativo se o lerp ainda estiver convergindo
        if (Math.abs(this.targetRatio - this.currentRatio) > 0.0002) {
            this.rafId = this.win.requestAnimationFrame(() => this.onRafStep());
        }
    }

    handlePointerLeave() {
        this.isPointerDownOnGutter = false;
        this._suppressedUntilMove = false;
        this._suppressedOriginX = null;
        this._suppressedOriginY = null;
        if (this.ribbonCanvas) {
            this.ribbonCanvas.classList.remove("active-tracking");
        }
        this.hide();
    }

    navigateToItem(item, smooth = true) {
        if (!item) return;
        const container = this.getScrollContainer();
        if (!container) return;

        if (typeof flushAllPendingChunks === "function") {
            flushAllPendingChunks(container.querySelector("#media-tree-list") || container);
        }

        const triggerHighlight = () => {
            const allVideos = STATE.allVideos || [];
            const allPhotos = STATE.allPhotos || [];
            const mediaColor = this.colorExtractor
                ? this.colorExtractor.getColor(item, allVideos, allPhotos)
                : null;
            applyRevealPulse(item, mediaColor);
        };

        const containerRect = container.getBoundingClientRect();
        const itemRect = item.getBoundingClientRect();
        const isHeader = item.classList.contains("gallery-sticky-header") || item.classList.contains("tree-folder-header");
        const targetBlock = item.closest(".gallery-block");
        let desiredScrollTop;
        if (isHeader && targetBlock) {
            const bRect = targetBlock.getBoundingClientRect();
            desiredScrollTop = container.scrollTop + (bRect.top - containerRect.top);
        } else if (item.classList.contains("gallery-item") || item.classList.contains("media-card")) {
            // Se for um item de mídia específico, ancora o item visível logo abaixo do cabeçalho sticky (~40px)
            const itemTop = (itemRect.top - containerRect.top) + container.scrollTop;
            desiredScrollTop = Math.max(0, itemTop - 42);
        } else if (targetBlock) {
            const bRect = targetBlock.getBoundingClientRect();
            desiredScrollTop = container.scrollTop + (bRect.top - containerRect.top);
        } else {
            const itemCenter = (itemRect.top - containerRect.top) + container.scrollTop + (itemRect.height / 2);
            desiredScrollTop = itemCenter - (containerRect.height / 2);
        }
        const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
        const targetScroll = Math.max(0, Math.min(maxScroll, desiredScrollTop));

        if (!smooth) {
            container.scrollTop = targetScroll;
            this.updateCursorPosition();
            triggerHighlight();
            return;
        }

        // Rolagem suave personalizada com desaceleração elegante (Ease-Out Quartic, 320ms)
        this.smoothScrollTo(container, targetScroll, 320, () => {
            if (item && item.isConnected) {
                const cRect = container.getBoundingClientRect();
                const iRect = item.getBoundingClientRect();
                const currentCenter = iRect.top + (iRect.height / 2);
                const contCenter = cRect.top + (cRect.height / 2);
                const diff = currentCenter - contCenter;
                if (!targetBlock && !item.classList.contains("gallery-item") && Math.abs(diff) > 8) {
                    container.scrollTop = Math.max(0, Math.min(container.scrollHeight - container.clientHeight, container.scrollTop + diff));
                }
            }
            this.updateCursorPosition();
            triggerHighlight();
        });
    }

    smoothScrollTo(container, targetY, duration = 320, onComplete = null) {
        const startY = container.scrollTop;
        const diff = targetY - startY;
        const win = this.win || container?.ownerDocument?.defaultView || window;

        if (typeof container._cancelScrollAnim === "function") {
            container._cancelScrollAnim();
        } else if (container._scrollAnimId) {
            win.cancelAnimationFrame(container._scrollAnimId);
            container._scrollAnimId = null;
        }

        if (Math.abs(diff) < 2) {
            container.scrollTop = targetY;
            if (onComplete) onComplete();
            return;
        }

        let animStartTime = null;
        // Curva de desaceleração suave: Ease-Out Quartic (320ms ágil para NLE)
        const easeOutQuart = (t) => 1 - Math.pow(1 - t, 4);

        const cancelOnUserInteraction = () => {
            if (typeof container._cancelScrollAnim === "function") {
                container._cancelScrollAnim();
            }
        };
        const cleanup = () => {
            container.removeEventListener("wheel", cancelOnUserInteraction);
            container.removeEventListener("pointerdown", cancelOnUserInteraction);
            container._cancelScrollAnim = null;
            if (container._scrollAnimId) {
                win.cancelAnimationFrame(container._scrollAnimId);
                container._scrollAnimId = null;
            }
        };
        container._cancelScrollAnim = cleanup;
        container.addEventListener("wheel", cancelOnUserInteraction, { passive: true, once: true });
        container.addEventListener("pointerdown", cancelOnUserInteraction, { passive: true, once: true });

        const step = (currentTime) => {
            if (animStartTime === null) {
                animStartTime = currentTime;
            }
            const elapsed = Math.max(0, currentTime - animStartTime);
            const progress = Math.min(1, elapsed / duration);
            const eased = easeOutQuart(progress);

            container.scrollTop = startY + (diff * eased);

            if (progress < 1) {
                container._scrollAnimId = win.requestAnimationFrame(step);
            } else {
                container.scrollTop = targetY;
                cleanup();
                if (onComplete) onComplete();
            }
        };

        container._scrollAnimId = win.requestAnimationFrame(step);
    }

    handlePointerDown(e) {
        if (!this.isEnabled) return;
        const doc = this.activeDoc || document;
        if (this.isAnyModalOpen() || doc.querySelector(".custom-context-menu")) return;
        const container = this.getScrollContainer();
        if (!container) return;

        let hitEl = null;
        try {
            hitEl = doc.elementFromPoint(e.clientX, e.clientY);
        } catch (err) {}

        const isOnSplitter = Boolean(
            (e.target?.closest && e.target.closest(".panel-splitter, .panel-splitter-v, [class*='splitter-']")) ||
            (hitEl?.closest && hitEl.closest(".panel-splitter, .panel-splitter-v, [class*='splitter-']"))
        );
        if (isOnSplitter) {
            this.hide();
            return;
        }

        const activeTab = doc.querySelector("#sidebar-left .tab-content.active")?.id;
        if (activeTab !== "tab-media" && activeTab !== "tab-videos" && activeTab !== "tab-photos") return;
        
        // Se o clique ocorreu dentro do tooltip visível -> "Clique: Ir" para o item
        if (this.tooltipEl && this.tooltipEl.classList.contains("visible") && e.target && this.tooltipEl.contains(e.target)) {
            const targetItem = this.currentTargetItem;
            this.suppressUntilMove(e.clientX, e.clientY);
            if (!e.altKey && window.libraryInstance && window.libraryInstance._activeDecoupageFilterKey) {
                window.libraryInstance.clearDecoupageFilter();
            }
            if (targetItem) {
                this.navigateToItem(targetItem, true);
            }
            return;
        }

        const rect = container.getBoundingClientRect();
        const isInsideGutter = (e.clientX >= rect.right - 20 && e.clientX <= rect.right + 2 && e.clientY >= rect.top && e.clientY <= rect.bottom);
        if (isInsideGutter) {
            if (!hitEl || (!container.contains(hitEl) && hitEl !== container && !hitEl.closest("#sidebar-left"))) {
                return;
            }
            if (hitEl.closest(".modal-overlay, #timeline-alternatives-popup, #timeline-alternatives-backdrop, #modal-timeline-help, #modal-edit-marker, .custom-context-menu")) {
                return;
            }

            this.isPointerDownOnGutter = true;

            // Cancela animações prévias para ancoragem física imediata sem desvios
            if (typeof container._cancelScrollAnim === "function") {
                container._cancelScrollAnim();
            }
            if (this.rafId) {
                this.win.cancelAnimationFrame(this.rafId);
                this.rafId = null;
            }

            // Posição física exata do clique (sem atraso de lerp)
            const exactRatio = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
            this.targetRatio = exactRatio;
            this.currentRatio = exactRatio;
            this.lastRawRatio = exactRatio;

            this.updateAtRatio(exactRatio, e, activeTab);

            // Alt + Clique na calha: Filtra exclusivamente a cena cromática correspondente
            if (e.altKey && this.currentTargetItem) {
                const targetBlock = this.currentTargetItem.closest(".gallery-block") || (this.currentTargetItem.classList?.contains("gallery-block") ? this.currentTargetItem : null);
                const groupKey = targetBlock?.dataset?.groupKey;
                const headerLabel = targetBlock?.querySelector(".gallery-header-title span:last-child")?.textContent || "Cena";
                if (groupKey && window.libraryInstance && typeof window.libraryInstance.applyDecoupageExclusiveFilter === "function") {
                    window.libraryInstance.applyDecoupageExclusiveFilter(groupKey, headerLabel);
                    this.suppressUntilMove(e.clientX, e.clientY);
                    return;
                }
            } else if (!e.altKey && window.libraryInstance && window.libraryInstance._activeDecoupageFilterKey) {
                // Se havia filtro exclusivo ativo e o usuário deu um clique normal (sem Alt) na calha/fita, descarta o filtro
                window.libraryInstance.clearDecoupageFilter();
            }

            if (this.currentTargetItem) {
                this.navigateToItem(this.currentTargetItem, true);
            } else {
                const targetScrollTop = exactRatio * (container.scrollHeight - container.clientHeight);
                container.scrollTo({ top: targetScrollTop, behavior: "smooth" });
                this.updateCursorPosition();
            }

            // Oculta imediatamente o card e suprime até que o mouse se movimente novamente
            this.suppressUntilMove(e.clientX, e.clientY);
        }
    }

    handlePointerUp() {
        this.isPointerDownOnGutter = false;
    }

    handleWheel(e) {
        if (this.isAnyModalOpen()) {
            this.hide();
            return;
        }
        if (!e.shiftKey) return;
        if (!this.isPointerOnIndex(e)) return;

        e.preventDefault();
        e.stopPropagation();

        const rawDelta = e.deltaY !== 0 ? e.deltaY : e.deltaX;
        if (rawDelta === 0) return;

        const delta = rawDelta < 0 ? 12 : -12;
        this.thumbWidth = Math.max(80, Math.min(320, this.thumbWidth + delta));
        if (this.tooltipEl) {
            this.tooltipEl.style.setProperty("--scroll-thumb-width", `${this.thumbWidth}px`);
        }
        localStorage.setItem("library_scroll_preview_thumb_width", this.thumbWidth);

        // Se ainda não tinha item renderizado, renderiza a partir da posição do cursor
        if (!this.currentTargetItem) {
            const container = this.getScrollContainer();
            if (container) {
                const rect = container.getBoundingClientRect();
                const ratio = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
                const doc = this.activeDoc || document;
                const activeTab = doc.querySelector("#sidebar-left .tab-content.active")?.id || "tab-media";
                this.updateAtRatio(ratio, e, activeTab);
            }
        }

        let hoverEvent = this.lastHoverEvent || e;
        const container = this.getScrollContainer();
        if (container) {
            this.positionTooltip(hoverEvent, container.getBoundingClientRect());
        }
    }

    bindEvents() {
        // Métodos vinculados dinamicamente via attachToWindow()
    }

    bindSettings() {
        const doc = this.activeDoc || document;
        const chkEnabled = doc.getElementById("chk-scroll-index-enabled") || document.getElementById("chk-scroll-index-enabled");
        const selDwell = doc.getElementById("sel-scroll-index-dwell") || document.getElementById("sel-scroll-index-dwell");
        const chkRibbon = doc.getElementById("chk-scroll-color-ribbon-enabled") || document.getElementById("chk-scroll-color-ribbon-enabled");
        const selRibbonStyle = doc.getElementById("sel-scroll-color-ribbon-style") || document.getElementById("sel-scroll-color-ribbon-style");

        if (chkEnabled) {
            chkEnabled.checked = this.isEnabled;
            chkEnabled.addEventListener("change", (e) => {
                this.isEnabled = e.target.checked;
                localStorage.setItem("library_scroll_index_enabled", this.isEnabled);
                if (!this.isEnabled) this.hide();
            });
        }

        if (selDwell) {
            selDwell.value = String(this.dwellDelay);
            selDwell.dispatchEvent(new Event("change"));
            selDwell.addEventListener("change", (e) => {
                this.dwellDelay = parseInt(e.target.value, 10);
                localStorage.setItem("library_scroll_index_dwell", this.dwellDelay);
            });
        }

        if (chkRibbon) {
            chkRibbon.checked = this.isRibbonEnabled && this.ribbonStyle !== "off";
            chkRibbon.addEventListener("change", (e) => {
                this.isRibbonEnabled = e.target.checked;
                localStorage.setItem("library_scroll_color_ribbon_enabled", this.isRibbonEnabled);
                if (!this.isRibbonEnabled) {
                    this.ribbonStyle = "off";
                    if (selRibbonStyle) {
                        selRibbonStyle.value = "off";
                        selRibbonStyle.dispatchEvent(new Event("change"));
                    }
                    localStorage.setItem("library_scroll_color_ribbon_style", "off");
                } else {
                    if (this.ribbonStyle === "off") {
                        this.ribbonStyle = "blocks";
                        if (selRibbonStyle) {
                            selRibbonStyle.value = "blocks";
                            selRibbonStyle.dispatchEvent(new Event("change"));
                        }
                    }
                    localStorage.setItem("library_scroll_color_ribbon_style", this.ribbonStyle);
                }
                this.requestRibbonRedraw();
            });
        }

        if (selRibbonStyle) {
            selRibbonStyle.value = this.ribbonStyle;
            selRibbonStyle.dispatchEvent(new Event("change"));
            selRibbonStyle.addEventListener("change", (e) => {
                this.ribbonStyle = e.target.value;
                localStorage.setItem("library_scroll_color_ribbon_style", this.ribbonStyle);
                if (this.ribbonStyle === "off") {
                    this.isRibbonEnabled = false;
                    if (chkRibbon) chkRibbon.checked = false;
                    localStorage.setItem("library_scroll_color_ribbon_enabled", false);
                } else {
                    this.isRibbonEnabled = true;
                    if (chkRibbon) chkRibbon.checked = true;
                    localStorage.setItem("library_scroll_color_ribbon_enabled", true);
                }
                this.requestRibbonRedraw();
            });
        }
    }

    updateAtRatio(ratio, mouseEvent, activeTabId) {
        const doc = this.activeDoc || document;
        if (!this.isEnabled || this._suppressedUntilMove || doc.querySelector(".custom-context-menu")) {
            this.hide();
            return;
        }

        const container = this.getScrollContainer();
        if (!container) return;

        const containerRect = container.getBoundingClientRect();

        const activeTabEl = doc.getElementById(activeTabId);
        if (!activeTabEl) return;

        // Garante que blocos pendentes entraram no DOM antes de indexar
        if (typeof flushAllPendingChunks === "function") {
            flushAllPendingChunks(activeTabEl);
        }

        // Apenas itens visíveis (ignora pastas recolhidas cujo offsetParent é null)
        const items = Array.from(activeTabEl.querySelectorAll(".tree-folder-header, .tree-file-item, .media-card, .gallery-item, .gallery-sticky-header")).filter(el => el.offsetParent !== null);
        if (items.length === 0) {
            this.hide();
            return;
        }

        // Mapeamento proporcional direto por índice: 0% = primeiro item, 100% = último item da lista.
        // Totalmente imune ao zoom das mídias ou à altura do viewport.
        const continuousIndex = ratio * (items.length - 1);
        const targetIndex = Math.max(0, Math.min(items.length - 1, Math.round(continuousIndex)));
        const bestItem = items[targetIndex] || items[0];

        // Se o item mudou, limpa o scrub de frame manual salvo do item anterior
        if (this.currentTargetItem !== bestItem) {
            this.videoScrubTime = null;
        }

        // Cálculo de frame de vídeo proporcional
        let currentFrameTime = null;
        if (bestItem.hasAttribute("data-video-id") || Boolean(bestItem.dataset?.videoId)) {
            const rawVidId = bestItem.getAttribute("data-video-id") || bestItem.dataset?.videoId;
            const vidId = parseInt(rawVidId, 10);
            const video = (STATE.allVideos || []).find(v => v.id === vidId);
            if (video && video.duration > 0) {
                if (this.videoScrubTime !== null) {
                    currentFrameTime = this.videoScrubTime;
                } else {
                    const slotProgress = Math.max(0, Math.min(1, continuousIndex - targetIndex + 0.5));
                    currentFrameTime = slotProgress * video.duration;
                }
            }
        }

        this.renderItemData(bestItem, items, activeTabId, currentFrameTime);
        this.positionTooltip(mouseEvent, containerRect);

        // Gerenciamento de Dwell Time (Expansão progressiva ao parar)
        if (this.currentTargetItem !== bestItem) {
            this.currentTargetItem = bestItem;
            this.tooltipEl.classList.remove("expanded");
            clearTimeout(this.dwellTimer);

            if (this.dwellDelay > 0) {
                const win = this.win;
                this.dwellTimer = win.setTimeout(() => {
                    this.tooltipEl.classList.add("expanded");
                    if (win && typeof win.requestAnimationFrame !== "undefined") {
                        win.requestAnimationFrame(() => {
                            if (this.lastHoverEvent && this.tooltipEl && this.tooltipEl.classList.contains("visible")) {
                                const currentContainer = this.getScrollContainer();
                                if (currentContainer) {
                                    this.positionTooltip(this.lastHoverEvent, currentContainer.getBoundingClientRect());
                                }
                            }
                        });
                    } else if (this.lastHoverEvent) {
                        const currentContainer = this.getScrollContainer();
                        if (currentContainer) {
                            this.positionTooltip(this.lastHoverEvent, currentContainer.getBoundingClientRect());
                        }
                    }
                }, this.dwellDelay);
            }
        }
    }

    renderItemData(itemEl, allItems, activeTabId, currentFrameTime = null) {
        if (!this.tooltipEl || !this.dom) return;

        const { thumbImg, thumbIcon, thumbBadge, thumbProgress, thumbProgressBar, folderSpan, folderIcon, titleEl, badgeEl, durationEl, summaryEl, tagsRow, posEl } = this.dom;

        const isFolder = itemEl.classList.contains("tree-folder-header") || itemEl.classList.contains("gallery-sticky-header");
        const cardIndex = allItems.indexOf(itemEl);
        if (posEl) posEl.textContent = `Posição: ${cardIndex + 1} de ${allItems.length}`;

        const itemColor = this.colorExtractor ? this.colorExtractor.getColor(itemEl, STATE.allVideos || [], STATE.allPhotos || []) : null;
        let cardAccent = itemColor;
        if (!cardAccent || cardAccent === "#64748b" || cardAccent === "#475569") {
            cardAccent = isFolder ? "#8b5cf6" : "var(--accent)";
        }
        this.tooltipEl.style.setProperty("--card-accent-color", cardAccent);
        if (folderIcon) folderIcon.style.color = cardAccent;

        if (isFolder) {
            const isStickyHeader = itemEl.classList.contains("gallery-sticky-header");
            const folderName = itemEl.querySelector(".folder-name, .gallery-header-title span:last-child")?.textContent?.trim() || (isStickyHeader ? "Grupo" : "Pasta");
            if (folderSpan) folderSpan.textContent = isStickyHeader ? "Grupo Galeria" : "Diretório";
            if (titleEl) titleEl.textContent = folderName;
            if (badgeEl) {
                badgeEl.className = "scroll-index-badge";
                badgeEl.textContent = isStickyHeader ? "Grupo" : "Pasta";
            }
            const metaCount = isStickyHeader ? itemEl.querySelector(".gallery-header-meta")?.textContent?.trim() : "";
            if (durationEl) durationEl.textContent = metaCount || "";
            if (thumbBadge) thumbBadge.style.display = "none";
            if (thumbImg) {
                thumbImg.dataset.activeSrc = "";
                thumbImg.style.display = "none";
            }
            if (thumbIcon) {
                thumbIcon.style.display = "block";
                thumbIcon.className = (isStickyHeader ? "fa-solid fa-layer-group" : "fa-solid fa-folder") + " scroll-index-icon";
                thumbIcon.style.color = "var(--color-violet)";
            }
            if (thumbProgress) thumbProgress.style.display = "none";

            if (summaryEl) summaryEl.textContent = isStickyHeader ? (metaCount ? `Grupo contendo ${metaCount}.` : `Grupo de mídias da galeria.`) : `Pasta contendo mídias organizadas.`;
            if (tagsRow) tagsRow.innerHTML = "";
        } else {
            // Na aba unificada video e foto convivem: o atributo do card decide.
            const isVideo = itemEl.hasAttribute("data-video-id") || Boolean(itemEl.dataset?.videoId) || activeTabId === "tab-videos";
            const isPhoto = itemEl.hasAttribute("data-photo-id") || Boolean(itemEl.dataset?.photoId) || activeTabId === "tab-photos";
            
            const parentFolderName = itemEl.closest(".tree-folder-container")?.querySelector(".tree-folder-header .folder-name")?.textContent
                || itemEl.closest(".gallery-block")?.querySelector(".gallery-sticky-header .gallery-header-title span:last-child")?.textContent
                || "Biblioteca";
            if (folderSpan) folderSpan.textContent = parentFolderName;

            if (isVideo) {
                const vidId = parseInt(itemEl.getAttribute("data-video-id") || itemEl.dataset?.videoId, 10);
                const video = (STATE.allVideos || []).find(v => v.id === vidId);

                if (video) {
                    // Resumo executivo / título inteligente
                    const executiveTitle = getFriendlyTitle(video);
                    if (titleEl) titleEl.textContent = executiveTitle;

                    const isInterview = video.video_type === "interview";
                    if (badgeEl) {
                        badgeEl.className = `scroll-index-badge ${isInterview ? 'tag-interview' : 'tag-broll'}`;
                        badgeEl.textContent = isInterview ? "Fala" : "Bastidores";
                    }

                    if (video.duration) {
                        const formatSec = (sec) => {
                            const totalSec = Math.max(0, Math.floor(sec || 0));
                            const hrs = Math.floor(totalSec / 3600);
                            const mins = Math.floor((totalSec % 3600) / 60);
                            const s = totalSec % 60;
                            if (hrs > 0) {
                                return `${hrs}:${mins.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
                            }
                            return `${mins}:${s.toString().padStart(2, '0')}`;
                        };

                        const totalDurStr = formatSec(video.duration);
                        if (this.videoScrubTime !== null && currentFrameTime !== null && currentFrameTime >= 0) {
                            const curStr = formatSec(currentFrameTime);
                            if (durationEl) durationEl.innerHTML = `<i class="fa-regular fa-clock"></i> <span>${curStr} / ${totalDurStr}</span>`;
                            if (thumbBadge) {
                                thumbBadge.textContent = `${curStr} / ${totalDurStr}`;
                                thumbBadge.style.display = "block";
                            }
                        } else {
                            if (durationEl) durationEl.innerHTML = `<i class="fa-regular fa-clock"></i> <span>${totalDurStr}</span>`;
                            if (thumbBadge) {
                                thumbBadge.textContent = totalDurStr;
                                thumbBadge.style.display = "block";
                            }
                        }
                    } else {
                        if (durationEl) durationEl.textContent = "";
                        if (thumbBadge) thumbBadge.style.display = "none";
                    }

                    if (thumbProgress && thumbProgressBar) {
                        if (video.duration > 0 && currentFrameTime !== null && currentFrameTime >= 0) {
                            const pct = Math.max(0, Math.min(100, (currentFrameTime / video.duration) * 100));
                            thumbProgressBar.style.width = `${pct}%`;
                            thumbProgress.style.display = "block";
                        } else {
                            thumbProgress.style.display = "none";
                        }
                    }

                    const vVersion = video._thumbVersion || video.thumb_version || video.updated_at || "";
                    const qs = vVersion ? `?v=${vVersion}` : "";
                    const defaultThumbSrc = `/api/video/${video.id}/thumbnail${qs}`;

                    if (thumbImg) {
                        let targetSrc = defaultThumbSrc;
                        // Apenas tenta buscar frame específico via thumbnail-at se estiver fazendo scrub interativo DENTRO do tooltip
                        if (this.videoScrubTime !== null && currentFrameTime !== null && currentFrameTime >= 0) {
                            const roundedSec = Math.round(currentFrameTime * 2) / 2;
                            targetSrc = `/api/video/${video.id}/thumbnail-at?time=${roundedSec.toFixed(1)}&quality=low`;
                            
                            // Upgrade progressivo para HQ após 180ms de repouso no mesmo frame
                            if (this._scrollTooltipHqTimer) clearTimeout(this._scrollTooltipHqTimer);
                            this._scrollTooltipHqTimer = setTimeout(() => {
                                const hqSrc = `/api/video/${video.id}/thumbnail-at?time=${roundedSec.toFixed(1)}&quality=hq`;
                                const pre = new Image();
                                pre.onload = () => {
                                    if (thumbImg && thumbImg.dataset.activeSrc === targetSrc) {
                                        thumbImg.src = hqSrc;
                                    }
                                };
                                pre.src = hqSrc;
                            }, 180);
                        }

                        if (thumbImg.dataset.activeSrc !== targetSrc) {
                            thumbImg.dataset.activeSrc = targetSrc;
                            thumbImg.onerror = () => {
                                // Se a miniatura de frame (thumbnail-at) falhar (404), usa a miniatura principal de capa do vídeo
                                if (targetSrc !== defaultThumbSrc) {
                                    thumbImg.dataset.activeSrc = defaultThumbSrc;
                                    thumbImg.onerror = () => {
                                        if (thumbImg) thumbImg.style.display = "none";
                                        if (thumbIcon) thumbIcon.style.display = "block";
                                    };
                                    thumbImg.src = defaultThumbSrc;
                                } else {
                                    if (thumbImg) thumbImg.style.display = "none";
                                    if (thumbIcon) thumbIcon.style.display = "block";
                                }
                            };
                            thumbImg.src = targetSrc;
                        }
                        thumbImg.style.display = "block";
                    }
                    if (thumbIcon) {
                        thumbIcon.style.display = "none";
                        thumbIcon.className = (isInterview ? "fa-solid fa-microphone-lines" : "fa-solid fa-film") + " scroll-index-icon";
                        thumbIcon.style.color = isInterview ? "var(--accent)" : "var(--color-violet)";
                    }

                    if (summaryEl) summaryEl.textContent = video.summary || video.description || "Sem resumo narrativo gerado.";

                    // Tags e Personagens
                    if (tagsRow) {
                        tagsRow.innerHTML = "";
                        if (video.category) {
                            const catLabel = CATEGORY_LABELS[video.category] || video.category;
                            const chip = document.createElement("span");
                            chip.className = "scroll-index-tag-chip";
                            chip.textContent = `🏷️ ${catLabel}`;
                            tagsRow.appendChild(chip);
                        }
                        if (video.tags) {
                            try {
                                const parsed = typeof video.tags === "string" ? JSON.parse(video.tags) : video.tags;
                                if (Array.isArray(parsed)) {
                                    parsed.slice(0, 4).forEach(t => {
                                        const chip = document.createElement("span");
                                        if (t.startsWith("Person:") || t.startsWith("Speaker:")) {
                                            const pName = t.split(":")[1].trim();
                                            chip.className = "scroll-index-tag-chip person";
                                            chip.textContent = `👤 ${pName}`;
                                        } else {
                                            chip.className = "scroll-index-tag-chip";
                                            chip.textContent = t;
                                        }
                                        tagsRow.appendChild(chip);
                                    });
                                }
                            } catch(e) {}
                        }
                    }
                } else {
                    if (titleEl) titleEl.textContent = itemEl.querySelector("h4")?.textContent || "Vídeo";
                    if (thumbImg) thumbImg.style.display = "none";
                    if (thumbIcon) {
                        thumbIcon.style.display = "block";
                        thumbIcon.className = "fa-solid fa-film scroll-index-icon";
                    }
                    if (thumbBadge) thumbBadge.style.display = "none";
                    if (thumbProgress) thumbProgress.style.display = "none";
                    if (durationEl) durationEl.textContent = "";
                }
            } else if (isPhoto) {
                const photoId = parseInt(itemEl.getAttribute("data-photo-id") || itemEl.dataset?.photoId, 10);
                const photo = (STATE.allPhotos || []).find(p => p.id === photoId);

                if (photo) {
                    const friendlyPhotoTitle = photo.title || photo.description || photo.filename;
                    if (titleEl) titleEl.textContent = cleanTitle(friendlyPhotoTitle);
                    if (badgeEl) {
                        badgeEl.className = "scroll-index-badge tag-photo";
                        badgeEl.textContent = CATEGORY_LABELS[photo.category] || "Foto";
                    }
                    if (durationEl) durationEl.textContent = "";
                    if (thumbBadge) thumbBadge.style.display = "none";
                    if (thumbProgress) thumbProgress.style.display = "none";

                    const src = photo.proxy_path || (photo.filepath && (photo.filepath.startsWith('http') || photo.filepath.startsWith('/')) ? photo.filepath : `/originals/${photo.filename}`);
                    if (thumbImg) {
                        thumbImg.dataset.activeSrc = src;
                        thumbImg.src = src;
                        thumbImg.style.display = "block";
                        thumbImg.onerror = () => {
                            if (thumbImg) thumbImg.style.display = "none";
                            if (thumbIcon) thumbIcon.style.display = "block";
                        };
                    }
                    if (thumbIcon) {
                        thumbIcon.style.display = "none";
                        thumbIcon.className = "fa-solid fa-camera scroll-index-icon";
                        thumbIcon.style.color = "var(--color-emerald)";
                    }

                    if (summaryEl) summaryEl.textContent = photo.description || photo.caption || "Foto registrada de set/produção.";
                    if (tagsRow) {
                        tagsRow.innerHTML = "";
                        if (photo.category) {
                            const chip = document.createElement("span");
                            chip.className = "scroll-index-tag-chip";
                            chip.textContent = `🏷️ ${CATEGORY_LABELS[photo.category] || photo.category}`;
                            tagsRow.appendChild(chip);
                        }
                        if (photo.tags) {
                            try {
                                const parsed = typeof photo.tags === "string" ? JSON.parse(photo.tags) : photo.tags;
                                if (Array.isArray(parsed)) {
                                    parsed.slice(0, 3).forEach(t => {
                                        const chip = document.createElement("span");
                                        chip.className = "scroll-index-tag-chip";
                                        chip.textContent = t;
                                        tagsRow.appendChild(chip);
                                    });
                                }
                            } catch(e) {}
                        }
                    }
                } else {
                    if (titleEl) titleEl.textContent = itemEl.querySelector("h4")?.textContent || "Foto";
                    if (thumbImg) thumbImg.style.display = "none";
                    if (thumbIcon) {
                        thumbIcon.style.display = "block";
                        thumbIcon.className = "fa-solid fa-camera scroll-index-icon";
                    }
                    if (thumbBadge) thumbBadge.style.display = "none";
                    if (thumbProgress) thumbProgress.style.display = "none";
                    if (durationEl) durationEl.textContent = "";
                }
            }
        }
    }

    positionTooltip(mouseEvent, containerRect) {
        const win = this.activeWindow || window;
        const doc = this.activeDoc || win.document || document;
        this.ensureTooltipElement();
        if (!this.tooltipEl) return;
        this.tooltipEl.classList.add("visible");

        const tooltipRect = this.tooltipEl.getBoundingClientRect();
        const thumbHeight = Math.round(this.thumbWidth * 9 / 16);
        const expectedWidth = Math.max(tooltipRect.width || 0, this.thumbWidth, 320);
        const expectedHeight = tooltipRect.height || (thumbHeight + 150);

        const viewportHeight = Math.min(
            win.innerHeight || 99999,
            doc.documentElement?.clientHeight || 99999
        );
        const viewportWidth = Math.min(
            win.innerWidth || 99999,
            doc.documentElement?.clientWidth || 99999
        );

        const margin = 10;
        let top = mouseEvent.clientY - (thumbHeight / 2);
        
        // Garante que o card nunca ultrapasse a borda inferior da tela ao expandir com descrição
        if (top + expectedHeight > viewportHeight - margin) {
            top = viewportHeight - expectedHeight - margin;
        }
        // Garante que o card nunca ultrapasse o topo da janela
        top = Math.max(margin, top);

        // Por padrão: à direita da barra para não cobrir a mídia da biblioteca
        let left = containerRect.right + 6;

        // Se passar da borda direita da janela ou estiver maximizado: inverte para a esquerda da barra
        if (left + expectedWidth > viewportWidth - margin) {
            left = containerRect.right - 16 - expectedWidth - 6;
        }
        left = Math.max(margin, left);

        this.tooltipEl.style.top = `${Math.round(top)}px`;
        this.tooltipEl.style.left = `${Math.round(left)}px`;
    }

    suppressUntilMove(clientX, clientY) {
        this._suppressedUntilMove = true;
        this._suppressedOriginX = typeof clientX === "number" ? clientX : null;
        this._suppressedOriginY = typeof clientY === "number" ? clientY : null;
        this.hide();
    }

    hide() {
        this._isTracking = false;
        if (this.rafId) {
            this.win.cancelAnimationFrame(this.rafId);
            this.rafId = null;
        }
        if (this.tooltipEl) {
            this.tooltipEl.classList.remove("visible", "expanded");
        }
        if (this.ribbonCanvas) {
            this.ribbonCanvas.classList.remove("active-tracking");
        }
        this.win.clearTimeout(this.dwellTimer);
        if (this.splitterDismissTimer) {
            this.win.clearTimeout(this.splitterDismissTimer);
            this.splitterDismissTimer = null;
        }
        this.currentTargetItem = null;
        this.lastPointerX = null;
        this.lastPointerY = null;
        this.lastPointerTime = null;
        this.lastRawRatio = null;
        this.currentVelocity = 0;
        this.velocityX = 0;
        this.velocityY = 0;
        this.videoScrubTime = null;
    }
}

