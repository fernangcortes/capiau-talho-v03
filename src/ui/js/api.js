// Cliente unificado de comunicação com a API REST backend.

export function extractApiErrorDetail(err) {
    const raw = err?.message ?? String(err ?? "");
    if (!raw) return "Erro inesperado.";
    try {
        const parsed = JSON.parse(raw);
        if (typeof parsed?.detail === "string" && parsed.detail.trim()) {
            return parsed.detail.trim();
        }
        if (Array.isArray(parsed?.detail) && parsed.detail.length > 0) {
            const msgs = parsed.detail
                .map(d => (typeof d === "string" ? d : d?.msg))
                .filter(Boolean);
            if (msgs.length > 0) return msgs.join("; ");
        }
    } catch (_) { /* não é JSON */ }
    return raw;
}

export function formatDialogueAlignmentMode(mode) {
    if (!mode) return "";
    const labels = {
        ctc_ptbr: "Wav2Vec2 CTC",
        lcs_energia: "LCS + energia",
        lcs: "LCS",
        energia: "LCS + energia"
    };
    return labels[mode] || String(mode);
}

export function formatRealignFeedback(resp) {
    const mode = resp?.mode;
    const aviso = typeof resp?.aviso === "string" && resp.aviso.trim() ? resp.aviso.trim() : "";
    if (mode === "inalterado") {
        const base = "Áudio não encontrado (nem o original nem o proxy local). Tempos mantidos sem alteração.";
        return {
            ok: false,
            toastType: "warning",
            message: aviso ? `${base} ${aviso}` : base
        };
    }
    if (mode === "vazio" || mode === "sem_palavras_no_trecho") {
        return {
            ok: false,
            toastType: "warning",
            message: "Nenhuma palavra encontrada nesse trecho para realinhar."
        };
    }
    const modoLabel = formatDialogueAlignmentMode(mode) || "LCS + energia";
    const count = Number(resp?.updated_words ?? 0);
    const palLabel = count === 1 ? "1 palavra" : `${count} palavras`;
    const base = `Tempos realinhados (${palLabel} · ${modoLabel}).`;
    return {
        ok: true,
        toastType: aviso ? "warning" : "success",
        message: aviso ? `${base} ${aviso}` : base
    };
}

export class CapIAuAPI {
    static _localToken = null;
    static _tokenPromise = null;

    static clearLocalToken() {
        this._localToken = null;
    }

    static async getLocalToken(forceRefresh = false) {
        if (forceRefresh) {
            this._localToken = null;
        }
        if (this._localToken) {
            return this._localToken;
        }
        if (!forceRefresh && this._tokenPromise) {
            return this._tokenPromise;
        }
        this._tokenPromise = (async () => {
            try {
                const resp = await fetch("/api/auth/local-token", { cache: "no-store" });
                if (!resp || !resp.ok) return null;
                const data = await resp.json().catch(() => ({}));
                const token = typeof data?.token === "string" ? data.token.trim() : "";
                if (token) {
                    this._localToken = token;
                    return token;
                }
                return null;
            } catch {
                return null;
            } finally {
                this._tokenPromise = null;
            }
        })();
        return this._tokenPromise;
    }

    static async getAuthHeaders(extra = {}, forceRefresh = false) {
        const merged = {};
        if (typeof Headers !== "undefined" && extra instanceof Headers) {
            for (const [k, v] of extra.entries()) merged[k] = v;
        } else if (Array.isArray(extra)) {
            for (const [k, v] of extra) merged[k] = v;
        } else if (extra && typeof extra === "object") {
            Object.assign(merged, extra);
        }
        const token = await this.getLocalToken(forceRefresh);
        if (token) {
            const existingAuthKey = Object.keys(merged).find(k => k.toLowerCase() === "authorization");
            if (existingAuthKey && existingAuthKey !== "Authorization") {
                delete merged[existingAuthKey];
            }
            merged.Authorization = `Bearer ${token}`;
        }
        return merged;
    }

    static async request(endpoint, options = {}) {
        try {
            const buildOptions = async (forceRefresh = false) => {
                const headers = await this.getAuthHeaders(options.headers, forceRefresh);
                return { ...options, headers };
            };

            let response = await fetch(endpoint, await buildOptions(false));
            if (response.status === 401) {
                this.clearLocalToken();
                response = await fetch(endpoint, await buildOptions(true));
            }
            if (!response.ok) {
                const text = await response.text();
                throw new Error(text || `HTTP error! Status: ${response.status}`);
            }
            return await response.json();
        } catch (error) {
            if (error.name === "AbortError") {
                console.warn(`[API Timeout] Requisição para ${endpoint} excedeu o tempo limite.`);
            } else {
                console.error(`[API Error] Request failed for ${endpoint}:`, error);
            }
            throw error;
        }
    }

    // -- Saúde & Diagnósticos
    static fetchHealth() {
        return this.request("/api/health");
    }

    // -- Projetos & Documentos
    static fetchProjects() {
        return this.request("/api/projects");
    }

    static createProject(name, description) {
        return this.request("/api/projects", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name, description })
        });
    }

    static deleteProject(projectId) {
        return this.request(`/api/projects/${projectId}`, { method: "DELETE" });
    }

    static updateDriveLink(projectId, driveLink) {
        return this.request(`/api/project/${projectId}/drive-link`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ drive_link: driveLink })
        });
    }

    // Objetivo do projeto: uma frase que diz o que se produz com o material (a triagem usa para classificar)
    static updateProjectObjetivo(projectId, objetivo) {
        return this.request(`/api/project/${projectId}/objetivo`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ objetivo })
        });
    }

    static fetchDocuments(projectId) {
        return this.request(`/api/project/${projectId}/docs`);
    }

    static fetchDocument(docId) {
        return this.request(`/api/docs/${docId}`);
    }

    static deleteDocument(docId, projectId = 1) {
        return this.request(`/api/docs/${docId}?project_id=${projectId}`, { method: "DELETE" });
    }

    // -- Extração estruturada de roteiro (P2)
    static fetchStructurePreview(docId, projectId, llm = false) {
        return this.request(`/api/docs/${docId}/structure-preview?project_id=${projectId}&llm=${llm}`);
    }

    // Não usa o request() genérico: o chamador precisa distinguir 200/404/409
    // (rodada já em andamento) sem que um 409 vire uma Error genérica — mesmo
    // idioma de fetch cru já usado no upload de documento (dedupe, P1.3).
    static async extractDocStructure(docId, projectId, force = false) {
        const url = `/api/docs/${docId}/extract-structure?project_id=${projectId}&force=${force}`;
        let response = await fetch(url, {
            method: "POST",
            headers: await this.getAuthHeaders()
        });
        if (response.status === 401) {
            this.clearLocalToken();
            response = await fetch(url, {
                method: "POST",
                headers: await this.getAuthHeaders({}, true)
            });
        }
        const body = await response.json().catch(() => ({}));
        return { ok: response.ok, status: response.status, body };
    }

    static fetchDocExtraction(docId) {
        return this.request(`/api/docs/${docId}/extraction`);
    }

    static fetchScenes(projectId, docId = null, includeRejected = false) {
        let url = `/api/project/${projectId}/scenes?include_rejected=${includeRejected}`;
        if (docId) url += `&doc_id=${docId}`;
        return this.request(url);
    }

    static bulkSceneStatus(projectId, sceneIds, status) {
        return this.request(`/api/scenes/bulk-status`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ project_id: projectId, scene_ids: sceneIds, status })
        });
    }

    static fetchEntities(projectId, status = null) {
        let url = `/api/entities/project/${projectId}`;
        if (status) url += `?status=${status}`;
        return this.request(url);
    }

    static bulkEntityStatus(projectId, entityIds, status) {
        return this.request(`/api/entities/bulk-status`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ project_id: projectId, entity_ids: entityIds, status })
        });
    }

    // -- Sala de Entidades (E-B): edição de campos e fusão
    // -- Elenco e equipe antes da transcrição (src/services/elenco.py)
    static checkCast(projectId, itens = []) {
        return this.request(`/api/entities/project/${projectId}/elenco/conferir`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ itens })
        });
    }

    static saveCast(projectId, pessoas) {
        return this.request(`/api/entities/project/${projectId}/elenco`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ pessoas })
        });
    }

    static fetchTranscriberNames(projectId) {
        return this.request(`/api/entities/project/${projectId}/elenco/transcritor`);
    }

    static updateEntity(entityId, fields) {
        return this.request(`/api/entities/${entityId}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(fields)
        });
    }

    static mergeEntities(projectId, sourceId, targetId) {
        return this.request(`/api/entities/merge`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ project_id: projectId, source_id: sourceId, target_id: targetId })
        });
    }

    // -- Mídias (Vídeo, Foto, Rostos)
    static fetchVideos(projectId) {
        return this.request(`/api/videos?project_id=${projectId}`);
    }

    /** {avisos: {video_id: {estado, copia_s, original_s, mensagem}}}: cópias cortadas ou ilegíveis. */
    static fetchProxiesCortados(projectId) {
        return this.request(`/api/project/${projectId}/proxies-cortados`);
    }

    static fetchPhotos(projectId) {
        return this.request(`/api/photos?project_id=${projectId}`);
    }

    static deleteVideo(videoId) {
        return this.request(`/api/video/${videoId}`, { method: "DELETE" });
    }

    static deletePhoto(photoId) {
        return this.request(`/api/photo/${photoId}`, { method: "DELETE" });
    }

    static retryVideoProxy(videoId) {
        return this.request(`/api/video/${videoId}/retry`, { method: "POST" });
    }

    static retryPhotoProxy(photoId) {
        return this.request(`/api/photo/${photoId}/retry`, { method: "POST" });
    }

    static labelFace(faceId, name) {
        return this.request(`/api/faces/face/${faceId}/label`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name })
        });
    }

    static enhanceFace(faceId, raw = false) {
        const q = raw ? "?raw=true" : "";
        return this.request(`/api/faces/face/${faceId}/enhance${q}`, {
            method: "POST"
        });
    }


    static rejectFace(faceId, name = "") {
        return this.request(`/api/faces/face/${faceId}/reject`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name })
        });
    }

    static addManualFace(payload) {
        return this.request("/api/faces/face", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload)
        });
    }

    static fetchVideoFaces(videoId) {
        return this.request(`/api/faces/video/${videoId}/faces`);
    }

    static fetchPhotoFaces(photoId) {
        return this.request(`/api/faces/photo/${photoId}/faces`);
    }

    static fetchFaceContextMedia(faceId, windowSeconds = 2.5) {
        return this.request(`/api/faces/face/${faceId}/context-media?window_seconds=${windowSeconds}`);
    }

    // -- Waveforms de Áudio Reais
    static fetchVideoWaveform(videoId, force = false, sampleRate = 100) {
        return this.request(`/api/videos/${videoId}/waveform?force=${force}&sample_rate=${sampleRate}`);
    }

    static generateProjectWaveforms(projectId = 1, force = false, sampleRate = 100) {
        return this.request(`/api/projects/${projectId}/generate-waveforms?force=${force}&sample_rate=${sampleRate}`, {
            method: "POST"
        });
    }

    static fetchProjectSpeakers(projectId) {
        return this.request(`/api/project/${projectId}/speakers`);
    }

    static confirmCluster(projectId, clusterId, targetName = null) {
        return this.request("/api/faces/confirm-cluster", {
            method: "POST",
            body: JSON.stringify({ project_id: projectId, cluster_id: clusterId, target_name: targetName })
        });
    }

    // -- Ingestão e Processamento
    static selectFolder() {
        return this.request("/api/ingest/select-folder", { method: "POST" });
    }

    static selectFiles() {
        return this.request("/api/ingest/select-files", { method: "POST" });
    }

    static triggerExternalIngest(path, projectId, virtualFolder = "root") {
        return this.request("/api/ingest/external", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ path, project_id: projectId, virtual_folder: virtualFolder })
        });
    }

    static triggerExternalFilesIngest(paths, projectId, virtualFolder = "root") {
        return this.request("/api/ingest/external-files", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ paths, project_id: projectId, virtual_folder: virtualFolder })
        });
    }

    // -- Pastas Virtuais (Bins) & Gestão de Mídia
    static fetchProjectBins(projectId) {
        return this.request(`/api/project/${projectId}/bins`);
    }

    static createProjectBin(projectId, name, path, parentPath = "root", color = "#8b5cf6") {
        return this.request(`/api/project/${projectId}/bins`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ project_id: projectId, name, path, parent_path: parentPath, color })
        });
    }

    static renameProjectBin(projectId, oldPath, newPath, newName) {
        return this.request(`/api/project/${projectId}/bins/rename`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ project_id: projectId, old_path: oldPath, new_path: newPath, new_name: newName })
        });
    }

    static setProjectBinColor(projectId, path, color) {
        return this.request(`/api/project/${projectId}/bins/color`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ project_id: projectId, path, color })
        });
    }

    static deleteProjectBin(projectId, path, moveToParent = true) {
        return this.request(`/api/project/${projectId}/bins`, {
            method: "DELETE",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ project_id: projectId, path, move_to_parent: moveToParent })
        });
    }

    static moveMediaToBin(mediaType, mediaId, targetVirtualFolder) {
        return this.request("/api/media/move-to-bin", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ media_type: mediaType, media_id: mediaId, target_virtual_folder: targetVirtualFolder })
        });
    }

    static batchMoveMediaToBin(projectId, items, targetVirtualFolder) {
        return this.request("/api/media/batch-move-to-bin", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ project_id: projectId, items, target_virtual_folder: targetVirtualFolder })
        });
    }

    static updateMediaMetadata(mediaType, mediaId, fields) {
        return this.request(`/api/media/${mediaType}/${mediaId}/metadata`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(fields)
        });
    }

    static relinkProjectMedia(projectId, searchFolder) {
        return this.request(`/api/project/${projectId}/relink`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ project_id: projectId, search_folder: searchFolder })
        });
    }

    static transcribeVideo(videoId) {
        return this.request(`/api/video/${videoId}/transcribe`, { method: "POST" });
    }

    // Rota antiga: roda o lote DENTRO do servidor e sufoca a interface. Mantida
    // só porque outras telas podem chamá-la; o botão "Tudo" usa a de baixo.
    static transcribeAll(projectId) {
        return this.request(`/api/project/${projectId}/transcribe-all`, { method: "POST" });
    }

    // Lança o worker de transcrição em processo separado (B2). Devolve PID,
    // tamanho da fila e o aviso de que a busca sai do ar durante a rodada.
    static launchTranscriptionWorker(projectId, { force = false, ids = null, dryRun = false } = {}) {
        const params = new URLSearchParams();
        if (force) params.set("force", "true");
        if (dryRun) params.set("dry_run", "true");
        if (ids && ids.length) params.set("ids", ids.join(","));
        const qs = params.toString() ? `?${params}` : "";
        return this.request(`/api/project/${projectId}/transcribe-worker${qs}`, { method: "POST" });
    }

    static analyzeVideoVision(videoId, beatEmbedder = null) {
        const qs = beatEmbedder ? `?beat_embedder=${beatEmbedder}` : "";
        return this.request(`/api/video/${videoId}/analyze-vision${qs}`, { method: "POST" });
    }

    static analyzePhotoVision(photoId) {
        return this.request(`/api/photo/${photoId}/analyze-vision`, { method: "POST" });
    }

    static analyzeVideoAll(videoId) {
        return this.request(`/api/video/${videoId}/analyze-all`, { method: "POST" });
    }

    static analyzePhotoAll(photoId) {
        return this.request(`/api/photo/${photoId}/analyze-all`, { method: "POST" });
    }

    static openFolderInExplorer(path) {
        return this.request(`/api/project/open-folder-in-explorer`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ path: path || "" })
        });
    }

    // -- Triagem (E2.C2): correção de categoria e fila de revisão
    static updateVideoCategory(videoId, category, note = "") {
        return this.request(`/api/video/${videoId}/category`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ category, note })
        });
    }

    static updatePhotoCategory(photoId, category, note = "") {
        return this.request(`/api/photo/${photoId}/category`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ category, note })
        });
    }

    static updateVideoTitle(videoId, title) {
        return this.request(`/api/video/${videoId}/title`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ title })
        });
    }

    // -- Histórico de decupagem (título/descrição/resumo/tags)
    static fetchVideoMetadataHistory(videoId) {
        return this.request(`/api/video/${videoId}/metadata-history`);
    }

    static restoreVideoMetadataVersion(videoId, historyId) {
        return this.request(`/api/video/${videoId}/metadata-history/${historyId}/restore`, {
            method: "POST"
        });
    }

    static updatePhotoTitle(photoId, title) {
        return this.request(`/api/photo/${photoId}/title`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ title })
        });
    }

    static fetchTriageReview(projectId) {
        return this.request(`/api/project/${projectId}/triage/review`);
    }

    static fetchResolvedSettings(projectId) {
        return this.request(`/api/settings?project_id=${projectId}`);
    }

    // Lote de fotos no Google: metade do preço, resposta em até 24 h (src/services/lote_fotos.py)
    static loteFotos(projectId, acao = "", force = false) {
        const base = `/api/project/${projectId}/lote-fotos`;
        const qs = force ? "?force=true" : "";
        if (acao === "enviar") return this.request(base + qs, { method: "POST" });
        if (acao === "aplicar") return this.request(`${base}/aplicar`, { method: "POST" });
        if (acao === "descartar") return this.request(base, { method: "DELETE" });
        return this.request(base + qs);
    }

    static analyzeAllVision(projectId, force = false) {
        return this.request(`/api/project/${projectId}/analyze-all-vision?force=${force}`, { method: "POST" });
    }

    static fetchConversions() {
        // Timeout obrigatório: sem ele, um servidor engasgado deixa o pedido pendurado
        // para sempre e o laço da tela de Tarefas empilha conexões até estourar o limite
        // do navegador (6 por origem) — aí nem F5 recupera a página.
        return this.request("/api/conversions", { signal: AbortSignal.timeout(10000) });
    }

    static cancelConversion(videoId) {
        return this.request(`/api/video/${videoId}/cancel-conversion`, { method: "POST" });
    }

    static cancelAllAnalyses(projectId) {
        return this.request(`/api/media/cancel-all-analyses?project_id=${projectId || ''}`, { method: "POST" });
    }

    static pauseThumbnails(videoId) {
        return this.request(`/api/video/${videoId}/pause-thumbnails`, { method: "POST" });
    }

    static resumeThumbnails(videoId) {
        return this.request(`/api/video/${videoId}/resume-thumbnails`, { method: "POST" });
    }

    static cancelThumbnails(videoId) {
        return this.request(`/api/video/${videoId}/cancel-thumbnails`, { method: "POST" });
    }

    static dismissTask(taskKey) {
        return this.request(`/api/task/${taskKey}`, { method: "DELETE" });
    }

    static deleteVideoProxy(videoId) {
        return this.request(`/api/video/${videoId}/proxy`, { method: "DELETE" });
    }

    static deletePhotoProxy(photoId) {
        return this.request(`/api/photo/${photoId}/proxy`, { method: "DELETE" });
    }

    static retryFailedConversions(projectId) {
        return this.request(`/api/project/${projectId}/retry-failed`, { method: "POST" });
    }

    static openProxiesFolder() {
        return this.request("/api/project/open-proxies-folder", { method: "POST" });
    }

    // -- Transcrições, Timelines, Clustering, Search & Chat
    static fetchTranscript(videoId) {
        return this.request(`/api/video/${videoId}/transcript`);
    }

    static fetchLegendasFonte(payload) {
        return this.request("/api/legendas/fonte", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload || {})
        });
    }

    // -- Vocabulário do projeto, nomes suspeitos e regras de estilo (Bloco 4G)
    static fetchVocabularioCorrecoesVideo(videoId) {
        return this.request(`/api/vocabulario/video/${videoId}/correcoes`);
    }

    static desfazerCorrecaoVocabulario(correcaoId) {
        return this.request(`/api/vocabulario/correcoes/${correcaoId}/desfazer`, {
            method: "POST"
        });
    }

    static decidirNomeSuspeito(payload) {
        return this.request("/api/vocabulario/decidir", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload || {})
        });
    }

    static confirmarRegraVocabulario(payload) {
        return this.request("/api/vocabulario/regras/confirmar", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload || {})
        });
    }

    static fetchRegrasEstiloLegenda(projectId = null) {
        const qs = (projectId !== null && projectId !== undefined && projectId !== "")
            ? `?project_id=${encodeURIComponent(projectId)}`
            : "";
        return this.request(`/api/vocabulario/regras-estilo${qs}`);
    }

    static saveRegrasEstiloLegenda(payload) {
        return this.request("/api/vocabulario/regras-estilo", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload || {})
        });
    }

    static fetchVideoVision(videoId, projectId = 1) {
        return this.request(`/api/video/${videoId}/vision?project_id=${projectId}`);
    }

    static clusterThemes(projectId) {
        return this.request(`/api/project/cluster-themes?project_id=${projectId}`, { method: "POST" });
    }

    static fetchThemes(projectId) {
        return this.request(`/api/themes?project_id=${projectId}`);
    }

    // O que um novo agrupamento refaz (automáticos) e o que deixa em paz (manuais, exclusões, fixados)
    static previewClusterThemes(projectId) {
        return this.request(`/api/project/cluster-themes/preview?project_id=${projectId}`);
    }

    // Renomear / descrever / fixar: payload com qualquer um de { title, description, pinned }
    static updateTheme(themeId, payload) {
        return this.request(`/api/theme/${themeId}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload)
        });
    }

    // Junta o tema themeId em intoThemeId (o destino mantém nome e descrição)
    static mergeTheme(themeId, intoThemeId) {
        return this.request(`/api/theme/${themeId}/merge`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ into_theme_id: intoThemeId })
        });
    }

    static search(query, projectId, mediaType = "", limit = 30, offset = 0) {
        let url = `/api/search?query=${encodeURIComponent(query)}&project_id=${projectId}&limit=${limit}&offset=${offset}`;
        if (mediaType) {
            url += `&media_type=${mediaType}`;
        }
        return this.request(url);
    }

    /** Todos os trechos em que as palavras foram ditas (sem paginação), com o total. */
    static searchExata(query, projectId, mediaType = "") {
        const params = new URLSearchParams({ query, project_id: projectId });
        if (mediaType) params.set("media_type", mediaType);
        return this.request(`/api/search/exata?${params}`);
    }

    static categorizeSearchResults(query, results) {
        return this.request("/api/search/categorize", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ query, results })
        });
    }

    static saveTimeline(projectId, name, description, cuts, tracks = null, fps = 24, width = 1920, height = 1080, meta = null) {
        const payload = {
            project_id: projectId,
            name,
            description,
            cuts,
            tracks,
            fps,
            width,
            height,
            ...(meta && typeof meta === "object" ? meta : {})
        };
        return this.request("/api/timeline", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload)
        });
    }

    static fetchTimelines(projectId, { openOnly = false, includeSequence = false } = {}) {
        const params = new URLSearchParams({ project_id: String(projectId) });
        if (openOnly) params.set("open_only", "true");
        if (includeSequence) params.set("include_sequence", "true");
        return this.request(`/api/timeline?${params.toString()}`);
    }

    static fetchTimelineDetail(timelineId) {
        return this.request(`/api/timeline/${timelineId}`);
    }

    static updateTimeline(timelineId, payload) {
        return this.request(`/api/timeline/${timelineId}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload || {})
        });
    }

    static duplicateTimeline(timelineId, payload = {}) {
        return this.request(`/api/timeline/${timelineId}/duplicate`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload || {})
        });
    }

    static deleteTimeline(timelineId) {
        return this.request(`/api/timeline/${timelineId}`, {
            method: "DELETE"
        });
    }

    static syncTimelineTabsState(projectId, openTimelineIds, activeTimelineId = null) {
        return this.request("/api/timeline/tabs/state", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                project_id: Number(projectId),
                open_timeline_ids: (openTimelineIds || []).map(Number).filter(Number.isFinite),
                active_timeline_id: activeTimelineId !== null && activeTimelineId !== undefined ? Number(activeTimelineId) : null
            })
        });
    }

    static _formImportacao(projectId, file, { nome = null, escolhas = null, edlFps = null, legendas = [] } = {}) {
        // FormData sem header Content-Type: o navegador define o boundary do multipart.
        const fd = new FormData();
        fd.append("project_id", String(projectId));
        if (nome && String(nome).trim()) fd.append("name", String(nome).trim());
        if (escolhas && Object.keys(escolhas).length) fd.append("escolhas", JSON.stringify(escolhas));
        if (edlFps) fd.append("edl_fps", String(edlFps));
        fd.append("file", file);
        for (const legenda of legendas) fd.append("legendas", legenda);
        return { method: "POST", body: fd };
    }

    /** Mostra o que o arquivo traz, sem gravar nada. */
    static analisarImportacao(projectId, file, opcoes) {
        return this.request("/api/timeline/importacao/analisar", this._formImportacao(projectId, file, opcoes));
    }

    static confirmarImportacao(projectId, file, opcoes) {
        return this.request("/api/timeline/importacao/confirmar", this._formImportacao(projectId, file, opcoes));
    }

    /** Liga os clipes offline da timeline à mídia que chegou ao projeto. */
    static religarTimeline(timelineId) {
        return this.request(`/api/timeline/${timelineId}/religar`, { method: "POST" });
    }

    static aiSuggestTimeline(payload) {
        return this.request("/api/timeline/ai-suggest", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload)
        });
    }

    static fetchThemeSegments(themeId) {
        return this.request(`/api/theme/${themeId}/segments`);
    }

    // fetchEntities vive na secao de extracao de roteiro (P2), com filtro opcional de
    // status. NAO redeclarar aqui: metodo estatico duplicado na mesma classe faz a
    // segunda definicao sobrescrever a primeira em silencio -- foi exatamente o bug
    // que mostrou a equipe inteira como "sugestao do roteiro" na curadoria (21/07).

    static enrichProject(projectId) {
        return this.request(`/api/entities/project/${projectId}/enrich`, { method: "POST" });
    }

    static cancelEnrichment(projectId) {
        return this.request(`/api/entities/project/${projectId}/enrich/cancel`, { method: "POST" });
    }

    static cancelTask(taskKey) {
        return this.request(`/api/task/${taskKey}/cancel`, { method: "POST" });
    }

    static relinkVideo(videoId, newFilepath) {
        return this.request(`/api/video/${videoId}/relink`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ new_filepath: newFilepath })
        });
    }

    static relinkProject(projectId, searchDir) {
        return this.request(`/api/projects/${projectId}/relink`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ search_dir: searchDir })
        });
    }


    static splitTranscript(videoId, startTime, newSpeakerId, aplicarSeguintes = false) {
        return this.request(`/api/video/${videoId}/split-transcript`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ start_time: startTime, new_speaker_id: newSpeakerId, aplicar_seguintes: Boolean(aplicarSeguintes) })
        });
    }

    static renameSpeaker(videoId, oldSpeakerId, newSpeakerId, globalRename = false, startTime = null, endTime = null) {
        return this.request(`/api/video/${videoId}/rename-speaker`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                old_speaker_id: oldSpeakerId,
                new_speaker_id: newSpeakerId,
                global_rename: globalRename,
                start_time: startTime,
                end_time: endTime
            })
        });
    }

    static async resolveForcedAlignerNeural(projectId = null) {
        try {
            const pid = projectId ?? (typeof window !== "undefined" ? window.STATE?.currentProjectId : null) ?? null;
            const resp = await this.fetchSettings(pid);
            const entry = resp?.values?.["asr.forced_aligner"] ?? resp?.["asr.forced_aligner"];
            const val = (entry && typeof entry === "object" && "value" in entry) ? entry.value : entry;
            return val === "ctc_ptbr";
        } catch (_) {
            return false;
        }
    }

    static async editDialogueSegment(videoId, startTime, endTime, newText, speakerId, options = {}) {
        const opts = (typeof options === "boolean") ? { usarNeural: options } : (options || {});
        const usarNeural = (opts.usarNeural !== undefined && opts.usarNeural !== null)
            ? Boolean(opts.usarNeural)
            : await this.resolveForcedAlignerNeural(opts.projectId ?? null);
        return this.request(`/api/video/${videoId}/edit-dialogue`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                start_time: startTime,
                end_time: endTime,
                new_text: newText,
                speaker_id: speakerId,
                usar_neural: usarNeural
            })
        });
    }

    static async realignTranscript(videoId, { startTime = null, endTime = null, usarNeural = null, projectId = null } = {}) {
        const resolvedNeural = (usarNeural !== undefined && usarNeural !== null)
            ? Boolean(usarNeural)
            : await this.resolveForcedAlignerNeural(projectId);
        const payload = { usar_neural: resolvedNeural };
        if (startTime !== undefined && startTime !== null && Number.isFinite(Number(startTime))) {
            payload.start_time = Number(startTime);
        }
        if (endTime !== undefined && endTime !== null && Number.isFinite(Number(endTime))) {
            payload.end_time = Number(endTime);
        }
        return this.request(`/api/video/${videoId}/transcript/realign`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload)
        });
    }

    static addThemeSegmentManual(themeId, projectId, videoId, startTime, endTime, speakerId, textExcerpt) {
        return this.request(`/api/theme/segment`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                theme_id: themeId,
                project_id: projectId,
                video_id: videoId,
                start_time: startTime,
                end_time: endTime,
                speaker_id: speakerId,
                text_excerpt: textExcerpt
            })
        });
    }

    static deleteThemeSegment(segmentId) {
        return this.request(`/api/theme/segment/${segmentId}`, {
            method: "DELETE"
        });
    }

    static fetchDiarizationClues(videoId, silenceThreshold = 1.2, enableSilence = true, enableQuestions = true, enableFaces = true) {
        return this.request(`/api/video/${videoId}/diarization-clues?silence_threshold=${silenceThreshold}&enable_silence=${enableSilence}&enable_questions=${enableQuestions}&enable_faces=${enableFaces}`);
    }


    static chat(projectId, message, history, clips = null, tracks = null, fps = 24.0, agentModel = null, customApiKey = null) {
        const bodyData = { message, history };
        if (clips !== null) {
            const safeFps = Number(fps) || 24.0;
            bodyData.clips = clips.map(c => ({
                id: c.id,
                video_id: Number(c.video_id),
                in_s: Number(c.in),
                out_s: Number(c.out),
                // Clipes do frontend guardam a posição em frames (timelineStartFrame);
                // timeline_start (segundos) só existe em payloads vindos do backend
                timeline_start_s: (c.timelineStartFrame !== undefined && c.timelineStartFrame !== null)
                    ? c.timelineStartFrame / safeFps
                    : (Number(c.timeline_start) || 0),
                track: c.track || "V1",
                link_id: c.link_id || null,
                origin: c.origin || "user",
                alternatives: c.alternatives || [],
                effects: c.effects || []
            }));
            bodyData.tracks = tracks || [];
            bodyData.fps = Number(fps) || 24.0;
            if (agentModel) bodyData.agent_model = agentModel;
            if (customApiKey) bodyData.custom_api_key = customApiKey;
        }
        return this.request(`/api/project/${projectId}/chat`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(bodyData)
        });
    }

    static onboardingChat(message, history = [], currentProjectName = null, currentProfile = null, customApiKey = null) {
        return this.request("/api/onboarding/chat", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                message,
                history,
                current_project_name: currentProjectName,
                current_profile: currentProfile,
                custom_api_key: customApiKey
            })
        });
    }

    /**
     * Chat do Welcome Hub com o texto chegando aos poucos (SSE em /api/onboarding/chat/stream).
     * Chama onEvent({type: "start"|"delta"|"done", ...}) a cada evento e resolve com o "done"
     * (mesmo formato de onboardingChat). `signal` (AbortController) interrompe a leitura.
     */
    static async onboardingChatStream(message, history = [], currentProjectName = null, currentProfile = null, { onEvent, signal } = {}) {
        const payload = JSON.stringify({
            message,
            history,
            current_project_name: currentProjectName,
            current_profile: currentProfile
        });
        const send = async (forceRefresh = false) => fetch("/api/onboarding/chat/stream", {
            method: "POST",
            headers: await this.getAuthHeaders({ "Content-Type": "application/json" }, forceRefresh),
            body: payload,
            signal
        });
        let response = await send(false);
        if (response.status === 401) {
            this.clearLocalToken();
            response = await send(true);
        }
        if (!response.ok || !response.body) {
            throw new Error((await response.text().catch(() => "")) || `HTTP ${response.status}`);
        }
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let done = null;
        for (;;) {
            const { value, done: ended } = await reader.read();
            if (ended) break;
            buffer += decoder.decode(value, { stream: true });
            let cut;
            while ((cut = buffer.indexOf("\n\n")) >= 0) {
                const block = buffer.slice(0, cut);
                buffer = buffer.slice(cut + 2);
                const line = block.split("\n").find(l => l.startsWith("data:"));
                if (!line) continue;
                const ev = JSON.parse(line.slice(5));
                if (ev.type === "error") throw new Error(ev.detail || "Falha no chat");
                if (ev.type === "done") done = ev;
                onEvent?.(ev);
            }
        }
        if (!done) throw new Error("A conversa terminou sem resposta completa");
        return done;
    }

    static saveOnboardingApiKey(provider, apiKey) {
        return this.request("/api/onboarding/api-key", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                provider,
                api_key: apiKey
            })
        });
    }

    static fetchAgentModels() {
        return this.request("/api/agent/models");
    }

    static fetchFaceClusters(projectId) {
        return this.request(`/api/faces/project/${projectId}/face-clusters`);
    }

    static clusterFaces(projectId, eps = 0.38, minSamples = 3, lockLabeled = true) {
        return this.request(`/api/faces/project/${projectId}/faces/cluster?eps=${eps}&min_samples=${minSamples}&lock_labeled=${lockLabeled}`, {
            method: "POST"
        });
    }

    static mergeClusters(projectId, srcClusterId, destClusterId, name) {
        return this.request(`/api/faces/project/${projectId}/faces/merge`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ src_cluster_id: srcClusterId, dest_cluster_id: destClusterId, name })
        });
    }

    static reassignFaces(projectId, faceIds, targetClusterId, targetName) {
        return this.request(`/api/faces/project/${projectId}/faces/reassign`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ face_ids: faceIds, target_cluster_id: targetClusterId, target_name: targetName })
        });
    }

    static renameProjectName(projectId, oldName, newName) {
        return this.request(`/api/faces/project/${projectId}/names/rename`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ old_name: oldName, new_name: newName })
        });
    }

    static deleteProjectName(projectId, name) {
        return this.request(`/api/faces/project/${projectId}/names/delete`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name })
        });
    }

    static mergeProjectNames(projectId, srcName, destName) {
        return this.request(`/api/faces/project/${projectId}/names/merge`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ src_name: srcName, dest_name: destName })
        });
    }

    static dissociateFaces(projectId, faceIds) {
        return this.request(`/api/faces/project/${projectId}/faces/dissociate`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ face_ids: faceIds })
        });
    }

    static fetchClusterFaces(projectId, clusterId, name = null) {
        let url = `/api/faces/project/${projectId}/face-clusters/${clusterId}/faces`;
        if (name !== null && name !== undefined) {
            url += `?name=${encodeURIComponent(name)}`;
        }
        return this.request(url);
    }

    static fetchUnlabeledFaces(projectId) {
        return this.request(`/api/faces/project/${projectId}/unlabeled-faces`);
    }

    static fetchS3Status() {
        return this.request("/api/faces/pipeline/s3/status");
    }

    static backupDatabase() {
        return this.request("/api/project/backup-db", { method: "POST" });
    }

    // -- Painel de Configurações da IA
    static fetchSettingsRegistry() {
        return this.request("/api/settings/registry");
    }

    static fetchSettings(projectId = null) {
        const qs = projectId ? `?project_id=${projectId}` : "";
        return this.request(`/api/settings${qs}`);
    }

    static updateGlobalSettings(values) {
        return this.request("/api/settings/global", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ values })
        });
    }

    static updateProjectSettings(projectId, values) {
        return this.request(`/api/settings/project/${projectId}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ values })
        });
    }

    static resetSettings(scope, projectId = null, keys = null) {
        const url = scope === "project"
            ? `/api/settings/project/${projectId}/reset`
            : "/api/settings/global/reset";
        return this.request(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ keys })
        });
    }

    static applySettingsPreset(presetId, scope = "global", projectId = null) {
        return this.request("/api/settings/preset", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ preset_id: presetId, scope, project_id: projectId })
        });
    }

    static fetchPrompts(projectId = null) {
        const qs = projectId ? `?project_id=${projectId}` : "";
        return this.request(`/api/settings/prompts${qs}`);
    }

    static updatePrompt(promptId, template, scope = "global", projectId = null) {
        return this.request(`/api/settings/prompts/${encodeURIComponent(promptId)}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ template, scope, project_id: projectId })
        });
    }

    static deletePromptOverride(promptId, scope = "global", projectId = null) {
        const qs = scope === "project" ? `?scope=project&project_id=${projectId}` : "?scope=global";
        return this.request(`/api/settings/prompts/${encodeURIComponent(promptId)}${qs}`, { method: "DELETE" });
    }

    static overrideVideoStatus(videoId, status) {
        return this.request(`/api/video/${videoId}/override-status`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ status })
        });
    }

    // -- Galeria Clean: Momentos Cruciais, Hover & Rotação
    static updateCrucialMoments(videoId, action = "toggle", timestamp = null, moments = null) {
        return this.request(`/api/video/${videoId}/crucial-moments`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action, timestamp, moments })
        });
    }

    static updateHoverDuration(videoId, duration) {
        return this.request(`/api/video/${videoId}/hover-duration`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ duration })
        });
    }

    static rotateMedia(mediaType, mediaId, step = 90, rotation = null) {
        return this.request(`/api/media/${mediaType}/${mediaId}/rotate?step=${step}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ rotation })
        });
    }
}


