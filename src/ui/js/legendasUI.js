// legendasUI.js — Diálogo flat NLE "Gerar legendas da sequência" (Estágio 4B E4).
//
// Lê e grava exclusivamente através de `TIMELINE_STATE`, `TIMELINE_HISTORY` e `CapIAuAPI`.
// Integra projeção (`legendaProjecao.js`), agrupamento clássico/dinâmico (`legendaAgrupamento.js`),
// avisos de leitura/sincronia (`legendaAvisos.js`), mesclagem (`legendaClipes.js`) e
// auditoria de voz/alucinação no servidor (`POST /api/legendas/fonte`).

import { CapIAuAPI } from "./api.js";
import { STATE } from "./state.js";
import { TIMELINE_STATE } from "./timelineState.js";
import { projetarPalavras } from "./legendaProjecao.js";
import { agruparClassico, agruparDinamico } from "./legendaAgrupamento.js";
import { avaliarCue, metricasCue } from "./legendaAvisos.js";
import { cuesParaClipes, mesclarRegeneracao } from "./legendaClipes.js";
import { regrasDasConfiguracoes, cpsParaIdioma } from "./legendaConfig.js";
import { TEXT_PRESETS } from "./textPresets.js";

function _esc(s) {
    return String(s ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

function _fmtTc(sec) {
    const s = Math.max(0, Number(sec) || 0);
    const m = Math.floor(s / 60);
    const r = (s % 60).toFixed(2).padStart(5, "0");
    return `${String(m).padStart(2, "0")}:${r}`;
}

export class LegendasUIManager {
    constructor() {
        this.modal = null;
        this._fontesCache = null;
        this._fontesCobertura = null;
        this._buscandoFontes = false;
        this._ultimoPreview = null;
        this._suspeitasIgnoradas = new Set(); // chaves `${vid}:${indice}` mantidas pelo usuário
        this._cfg = regrasDasConfiguracoes({}); // configurações legendas.* (recarregadas a cada abertura)
        this._initialized = false;
    }

    init() {
        if (this._initialized) return;
        this._initialized = true;
        this.modal = typeof document !== "undefined" ? document.getElementById("subtitle-generator-modal") : null;
        if (!this.modal) return;
        this._bindEvents();
    }

    open() {
        if (!this.modal) this.modal = document.getElementById("subtitle-generator-modal");
        if (!this.modal) return;
        this._popularPistasAudio();
        this.modal.classList.add("active");
        this._atualizarStatus("Clique em \"Gerar Prévia\" para carregar transcrições e auditar a voz.");
        this._carregarConfiguracoes();
    }

    /** Lê as configurações `legendas.*` (projeto > global > padrão) e põe os valores
     *  iniciais no diálogo. Falha de rede = padrões antigos, sem travar o diálogo. */
    async _carregarConfiguracoes() {
        try {
            const resp = await CapIAuAPI.fetchSettings(STATE.currentProjectId ?? null);
            this._cfg = regrasDasConfiguracoes(resp?.values || {});
        } catch (_) {
            this._cfg = regrasDasConfiguracoes({});
        }
        this._aplicarConfiguracoesNoDialogo();
    }

    _aplicarConfiguracoesNoDialogo() {
        const d = this._cfg.dialogo;
        const marcar = (id, v) => { const el = this._el(id); if (el) el.checked = Boolean(v); };
        marcar("leg-gen-snap-cuts", d.snapCortes);
        marcar("leg-gen-avoid-gcs", d.desviarGcs);
        marcar("leg-gen-dash-dialogue", d.dialogoTravessao);
        marcar("leg-gen-filter-halluc", d.filtrarAlucinacao);
        marcar("leg-gen-audit-voice", d.auditarVoz);
        marcar("leg-gen-discard-crumbs", d.descartarMigalhas);
        this._sincronizarCpsComIdioma();
    }

    _sincronizarCpsComIdioma() {
        const cpsEl = this._el("leg-gen-max-cps");
        const idioma = this._el("leg-gen-lang")?.value || "pt-BR";
        if (cpsEl) cpsEl.value = String(cpsParaIdioma(this._cfg, idioma));
    }

    /** Preset de texto escolhido no painel para o modo (ou o embutido em cuesParaClipes). */
    _presetDoModo(modo) {
        const id = this._cfg.presets[modo === "dinamica" ? "dinamica" : "classica"];
        return (TEXT_PRESETS || []).find(p => p && p.id === id) || null;
    }

    close() {
        if (this.modal) this.modal.classList.remove("active");
    }

    _el(id) {
        return this.modal ? this.modal.querySelector(`#${id}`) : null;
    }

    _atualizarStatus(msg, tipo = "info") {
        const el = this._el("leg-gen-status");
        if (!el) return;
        el.textContent = msg;
        el.style.color = tipo === "error" ? "#fb7185" : (tipo === "warn" ? "#facc15" : "var(--text-secondary)");
    }

    _popularPistasAudio() {
        const box = this._el("leg-gen-tracks");
        if (!box) return;
        const tracks = typeof TIMELINE_STATE.getAudioTracks === "function" ? TIMELINE_STATE.getAudioTracks() : [];
        if (tracks.length === 0) {
            box.innerHTML = `<span style="font-size: var(--fs-10); color: var(--text-muted);">Nenhuma pista de áudio.</span>`;
            return;
        }
        box.innerHTML = tracks.map(t => `
            <label style="display:flex; align-items:center; gap:var(--sp-4); font-size:var(--fs-10); color:var(--text-primary); cursor:pointer;">
                <input type="checkbox" class="leg-gen-track-chk" value="${_esc(t.id)}" ${t.muted ? "" : "checked"} style="accent-color:var(--accent);">
                <span>${_esc(t.name || t.id)}${t.muted ? " (muda)" : ""}</span>
            </label>
        `).join("");
    }

    _lerOpcoes() {
        const tracksSel = this.modal
            ? [...this.modal.querySelectorAll(".leg-gen-track-chk:checked")].map(i => i.value)
            : [];
        const modo = this._el("leg-gen-mode")?.value || "classica";
        const idioma = this._el("leg-gen-lang")?.value || "pt-BR";
        const faixa = this._el("leg-gen-range")?.value || "all";
        const libras = this._el("leg-gen-libras")?.value || "";
        const regMode = this._el("leg-gen-regen-mode")?.value || "preservar_editadas";
        const desloc = parseInt(this._el("leg-gen-shift-frames")?.value || "0", 10) || 0;
        const cpsCfg = cpsParaIdioma(this._cfg || regrasDasConfiguracoes({}), idioma);
        const maxCps = parseFloat(this._el("leg-gen-max-cps")?.value || String(cpsCfg)) || cpsCfg;
        return {
            modo,
            idioma,
            faixa,
            trackIds: tracksSel,
            librasPadrao: libras || null,
            regenMode: regMode,
            deslocarQuadros: desloc,
            maxCps,
            snapCortes: Boolean(this._el("leg-gen-snap-cuts")?.checked ?? true),
            desviarGcs: Boolean(this._el("leg-gen-avoid-gcs")?.checked ?? true),
            dialogoTravessao: Boolean(this._el("leg-gen-dash-dialogue")?.checked ?? true),
            incluirFalanteTag: Boolean(this._el("leg-gen-speaker-tags")?.checked ?? true),
            filtrarAlucinacao: Boolean(this._el("leg-gen-filter-halluc")?.checked ?? true),
            auditarVoz: Boolean(this._el("leg-gen-audit-voice")?.checked ?? true),
            descartarMigalhas: Boolean(this._el("leg-gen-discard-crumbs")?.checked ?? true),
        };
    }

    _coletarFontesAudio(trackIds, inOutRange = null) {
        const cuts = Array.isArray(STATE.activeTimelineCuts) ? STATE.activeTimelineCuts : [];
        const tracks = typeof TIMELINE_STATE.getAudioTracks === "function" ? TIMELINE_STATE.getAudioTracks() : [];
        const fps = Number(TIMELINE_STATE.fps) || 24;
        const validIds = new Set(trackIds.length > 0 ? trackIds : tracks.map(t => String(t.id)));
        const ids = new Set();
        const rangesByVideo = {};
        for (const c of cuts) {
            if (!c || c.disabled || !validIds.has(String(c.track))) continue;
            const vid = c.parent_video_id ?? c.video_id;
            if (vid === null || vid === undefined || vid === "") continue;
            const numVid = Number(vid);
            if (!Number.isFinite(numVid)) continue;
            const speed = (Number.isFinite(Number(c.speed)) && Number(c.speed) > 0) ? Number(c.speed) : 1.0;
            const srcIn = Number.isFinite(Number(c.in))
                ? Number(c.in)
                : ((c.inFrame !== undefined && c.inFrame !== null) ? Number(c.inFrame) / fps : 0);
            const hasFrames = Number.isFinite(Number(c.inFrame)) && Number.isFinite(Number(c.outFrame)) && Number(c.outFrame) > Number(c.inFrame);
            const durTl = hasFrames
                ? (Number(c.outFrame) - Number(c.inFrame)) / fps
                : ((Number.isFinite(Number(c.out)) && Number(c.out) > srcIn) ? (Number(c.out) - srcIn) / speed : 0);
            const srcOut = (Math.abs(speed - 1.0) <= 1e-6 && Number.isFinite(Number(c.out)) && Number(c.out) > srcIn)
                ? Number(c.out)
                : srcIn + durTl * speed;
            if (!Number.isFinite(srcIn) || !Number.isFinite(srcOut) || srcOut <= srcIn || durTl <= 0) continue;

            let a = srcIn;
            let b = srcOut;
            if (inOutRange && inOutRange.length === 2) {
                const tlStart = c.timelineStartFrame !== undefined && c.timelineStartFrame !== null
                    ? Number(c.timelineStartFrame) / fps
                    : Number(c.timeline_start ?? 0);
                const tlEnd = tlStart + durTl;
                const clipStart = Math.max(tlStart, inOutRange[0]);
                const clipEnd = Math.min(tlEnd, inOutRange[1]);
                if (clipEnd <= clipStart) continue;
                a = srcIn + (clipStart - tlStart) * speed;
                b = srcIn + (clipEnd - tlStart) * speed;
            }
            ids.add(numVid);
            const key = String(numVid);
            if (!rangesByVideo[key]) rangesByVideo[key] = [];
            rangesByVideo[key].push([Number(a.toFixed(3)), Number(b.toFixed(3))]);
        }
        return {
            videoIds: [...ids],
            rangesByVideo,
        };
    }

    /** Escopo da regeneração: IN–OUT (se escolhido) e, se só algumas pistas de áudio foram
     *  marcadas, os trechos de fonte delas. Legendas fora dele não são removidas. */
    _escopoRegeneracao(op, inOutRange) {
        const todas = typeof TIMELINE_STATE.getAudioTracks === "function" ? TIMELINE_STATE.getAudioTracks() : [];
        const sel = new Set((op.trackIds || []).map(String));
        const parcialPistas = sel.size > 0 && todas.some(t => !sel.has(String(t.id)));
        const fontes = parcialPistas ? this._coletarFontesAudio(op.trackIds, inOutRange).rangesByVideo : null;
        if (!inOutRange && !fontes) return null;
        return { inOutRange: inOutRange || null, fontes };
    }

    _coletarVideoIdsAudio(trackIds) {
        return this._coletarFontesAudio(trackIds).videoIds;
    }

    _medirTextoCanvas() {
        if (typeof document === "undefined") return null;
        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext?.("2d");
        if (!ctx) return null;
        return (txt, tam) => {
            ctx.font = `800 ${tam}px Montserrat, Inter, sans-serif`;
            return ctx.measureText(String(txt || "")).width;
        };
    }

    _cacheCobreFontes(rangesDesejados, auditarVoz) {
        if (!this._fontesCache || !this._fontesCobertura) return false;
        if (auditarVoz && !this._fontesCobertura.auditarVoz) return false;
        const cobertos = this._fontesCobertura.rangesByVideo || {};
        const tol = 0.05;
        for (const [vid, lista] of Object.entries(rangesDesejados || {})) {
            const cov = cobertos[vid];
            if (!Array.isArray(cov) || cov.length === 0) return false;
            for (const [a, b] of (lista || [])) {
                const ok = cov.some(([ca, cb]) => Number(ca) <= Number(a) + tol && Number(cb) >= Number(b) - tol);
                if (!ok) return false;
            }
        }
        return true;
    }

    _aoMudarEscopoOuFontes() {
        if (!this._fontesCache) return;
        const op = this._lerOpcoes();
        const fps = Number(TIMELINE_STATE.fps) || 24;
        let inOutRange = null;
        if (op.faixa === "in_out" && Number.isFinite(TIMELINE_STATE.inFrame) && Number.isFinite(TIMELINE_STATE.outFrame) && TIMELINE_STATE.outFrame > TIMELINE_STATE.inFrame) {
            inOutRange = [TIMELINE_STATE.inFrame / fps, TIMELINE_STATE.outFrame / fps];
        }
        const { rangesByVideo } = this._coletarFontesAudio(op.trackIds, inOutRange);
        if (this._cacheCobreFontes(rangesByVideo, op.auditarVoz)) {
            this._recalcularPreview();
        } else if (!this._buscandoFontes) {
            this.gerarPrevia();
        }
    }

    async gerarPrevia() {
        if (this._buscandoFontes) return;
        const op = this._lerOpcoes();
        const fps = Number(TIMELINE_STATE.fps) || 24;
        let inOutRange = null;
        if (op.faixa === "in_out" && Number.isFinite(TIMELINE_STATE.inFrame) && Number.isFinite(TIMELINE_STATE.outFrame) && TIMELINE_STATE.outFrame > TIMELINE_STATE.inFrame) {
            inOutRange = [TIMELINE_STATE.inFrame / fps, TIMELINE_STATE.outFrame / fps];
        }
        const { videoIds, rangesByVideo } = this._coletarFontesAudio(op.trackIds, inOutRange);
        if (videoIds.length === 0) {
            this._fontesCobertura = null;
            this._atualizarStatus("Nenhum clipe de áudio com vídeo associado nas pistas selecionadas.", "warn");
            this._renderizarPreview([], [], [], op.maxCps);
            return;
        }

        const btn = this._el("leg-gen-btn-preview");
        if (btn) btn.disabled = true;
        this._buscandoFontes = true;
        this._atualizarStatus(`Lendo transcrições e auditando voz (${videoIds.length} vídeo(s))…`);
        try {
            const resp = await CapIAuAPI.fetchLegendasFonte({
                video_ids: videoIds,
                ranges_by_video: rangesByVideo,
                filtrar_alucinacao: op.filtrarAlucinacao,
                auditar_voz: op.auditarVoz,
                silencio_db: this._cfg.fonte.silencio_db,
                silencio_min_s: this._cfg.fonte.silencio_min_s,
            });
            this._fontesCache = resp?.videos || {};
            this._fontesCobertura = { rangesByVideo, auditarVoz: op.auditarVoz };
            this._suspeitasIgnoradas.clear();
            this._recalcularPreview();
        } catch (err) {
            this._atualizarStatus(`Falha ao consultar /api/legendas/fonte: ${err?.message || err}`, "error");
        } finally {
            this._buscandoFontes = false;
            if (btn) btn.disabled = false;
        }
    }

    _recalcularPreview() {
        if (!this._fontesCache) return;
        const op = this._lerOpcoes();
        const fps = Number(TIMELINE_STATE.fps) || 24;
        const seq = {
            fps,
            tracks: TIMELINE_STATE.tracks || [],
            cuts: STATE.activeTimelineCuts || [],
            muteHiddenTracksPlayback: TIMELINE_STATE.muteHiddenTracksPlayback,
        };

        const palavrasPorVideo = {};
        const overlapsPorVideo = {};
        const suspeitasPorVideo = {};
        const suspeitasLista = [];
        const falhas = [];

        for (const [vid, info] of Object.entries(this._fontesCache)) {
            palavrasPorVideo[vid] = info.palavras || [];
            overlapsPorVideo[vid] = info.overlaps || [];
            if (info.falhou) falhas.push(`Vídeo ${vid}: ${info.motivo_falha || "transcrição degradada"}`);
            const rawSusp = Array.isArray(info.suspeitas) ? info.suspeitas : [];
            suspeitasPorVideo[vid] = rawSusp.map(s => {
                const key = `${vid}:${s.indice}`;
                const mantidaPeloUsuario = this._suspeitasIgnoradas.has(key);
                const p = (info.palavras || [])[s.indice];
                suspeitasLista.push({
                    key,
                    vid,
                    indice: s.indice,
                    palavra: p?.word || "",
                    tempo: p?.start_time ?? 0,
                    motivo: s.motivo,
                    removerPadrao: Boolean(s.remover_padrao),
                    ignorada: mantidaPeloUsuario,
                });
                return mantidaPeloUsuario ? { ...s, remover_padrao: false } : s;
            });
        }

        let inOutRange = null;
        if (op.faixa === "in_out" && Number.isFinite(TIMELINE_STATE.inFrame) && Number.isFinite(TIMELINE_STATE.outFrame) && TIMELINE_STATE.outFrame > TIMELINE_STATE.inFrame) {
            inOutRange = [TIMELINE_STATE.inFrame / fps, TIMELINE_STATE.outFrame / fps];
        }

        const proj = projetarPalavras(seq, palavrasPorVideo, {
            trackIds: op.trackIds,
            inOutRange,
            overlapsPorVideo,
            suspeitasPorVideo,
            aplicarRemocaoSuspeitas: op.filtrarAlucinacao,
        });

        // Configurações do painel primeiro; as escolhas feitas no diálogo por cima.
        const regras = {
            ...(op.modo === "dinamica" ? this._cfg.dinamicas : this._cfg.classicas),
            modo: op.modo,
            fps,
            cps: op.maxCps,
            idioma: op.idioma,
            snap_cortes: op.snapCortes,
            desviar_gcs: op.desviarGcs,
            dialogo_travessao: op.dialogoTravessao,
            incluir_falante_tag: op.incluirFalanteTag,
            libras_padrao: op.librasPadrao,
            descartar_migalhas_corte: op.descartarMigalhas,
            deslocar_quadros: op.deslocarQuadros,
        };
        const ctx = { cortesVideo: proj.cortesVideo, gcs: proj.gcs };
        const cues = op.modo === "dinamica"
            ? agruparDinamico(proj.palavras, regras, this._medirTextoCanvas(), ctx)
            : agruparClassico(proj.palavras, regras, ctx);

        const avisosPorCue = cues.map((cue, idx) => {
            const prox = cues.slice(idx + 1).find(c => (c.pistaIndice || 0) === (cue.pistaIndice || 0)) || null;
            return avaliarCue(cue, prox, regras, ctx);
        });

        this._ultimoPreview = { cues, avisosPorCue, op, regras, falhas, proj, escopo: this._escopoRegeneracao(op, inOutRange) };
        this._renderizarPreview(cues, avisosPorCue, suspeitasLista, op.maxCps);

        const nWarn = avisosPorCue.filter(a => a.length > 0).length;
        const migalhas = Array.isArray(cues.sobrasDescartadas) ? cues.sobrasDescartadas : [];
        const statusMsg = `${cues.length} legenda(s) pronta(s) · ${nWarn} com aviso · ${suspeitasLista.filter(s => s.removerPadrao && !s.ignorada).length} palavra(s) removida(s) em silêncio final.`
            + (migalhas.length
                ? ` ${migalhas.length} sobra(s) de 1–2 palavras cortada(s) pela edição ficaram sem legenda: ${migalhas.map(m => `"${m.texto}" (${_fmtTc(m.ini_fala)})`).join(", ")}.`
                : "")
            + (falhas.length ? ` ⚠️ ${falhas.join(" | ")}` : "");
        this._atualizarStatus(statusMsg, falhas.length ? "warn" : "info");
    }

    _renderizarPreview(cues, avisosPorCue, suspeitasLista, maxCps = 17) {
        const cpsLimite = Number.isFinite(Number(maxCps)) && Number(maxCps) > 0 ? Number(maxCps) : 17;
        const tbody = this._el("leg-gen-preview-body");
        if (tbody) {
            if (cues.length === 0) {
                tbody.innerHTML = `<tr><td colspan="5" style="padding:var(--sp-10);text-align:center;color:var(--text-muted);font-size:var(--fs-10);">Nenhuma legenda gerada.</td></tr>`;
            } else {
                tbody.innerHTML = cues.map((c, idx) => {
                    const m = metricasCue(c);
                    const avs = avisosPorCue[idx] || [];
                    const corCps = m.cps > 20 ? "#fb7185" : (m.cps > cpsLimite ? "#facc15" : "#34d399");
                    const posBadge = c.posicao === "topo" ? "TOPO" : (c.posicao === "dir" ? "DIR" : (c.posicao === "esq" ? "ESQ" : "BASE"));
                    const tags = avs.map(a => a.codigo).join(", ");
                    return `
                        <tr class="leg-gen-row" data-ini="${c.ini}" style="cursor:pointer;border-bottom:1px solid var(--border-glass);">
                            <td style="padding:4px 6px;font-family:monospace;font-size:var(--fs-10);white-space:nowrap;">${_fmtTc(c.ini)}</td>
                            <td style="padding:4px 6px;font-size:var(--fs-10);">${_esc(c.texto).replace(/\n/g, "<br>")}</td>
                            <td style="padding:4px 6px;font-size:var(--fs-10);color:${corCps};text-align:right;white-space:nowrap;">${m.cps.toFixed(1)}</td>
                            <td style="padding:4px 6px;font-size:var(--fs-9);color:var(--text-muted);white-space:nowrap;">${posBadge}${c.pistaIndice === 1 ? " · L2" : ""}</td>
                            <td style="padding:4px 6px;font-size:var(--fs-9);color:${avs.some(a => a.nivel === "error") ? "#fb7185" : "#facc15"};">${_esc(tags || "—")}</td>
                        </tr>
                    `;
                }).join("");
                tbody.querySelectorAll(".leg-gen-row").forEach(tr => {
                    tr.onclick = () => {
                        const t = parseFloat(tr.dataset.ini || "0");
                        const fps = Number(TIMELINE_STATE.fps) || 24;
                        if (typeof TIMELINE_STATE.setPlayheadFrame === "function") {
                            TIMELINE_STATE.setPlayheadFrame(Math.round(t * fps));
                        }
                    };
                });
            }
        }

        const suspBox = this._el("leg-gen-suspeitas");
        if (suspBox) {
            if (!suspeitasLista.length) {
                suspBox.innerHTML = `<span style="font-size:var(--fs-10);color:var(--text-muted);">Nenhuma suspeita de alucinação ou sincronia.</span>`;
            } else {
                suspBox.innerHTML = suspeitasLista.slice(0, 40).map(s => `
                    <label style="display:flex;align-items:center;gap:var(--sp-6);font-size:var(--fs-10);color:var(--text-secondary);">
                        ${s.removerPadrao ? `<input type="checkbox" class="leg-gen-susp-keep" data-key="${_esc(s.key)}" ${s.ignorada ? "checked" : ""} style="accent-color:var(--accent);">` : `<span style="color:#facc15;">●</span>`}
                        <span style="font-family:monospace;">${_fmtTc(s.tempo)}</span>
                        <strong style="color:var(--text-primary);">"${_esc(s.palavra)}"</strong>
                        <span>(${_esc(s.motivo)}${s.removerPadrao ? (s.ignorada ? " — mantida" : " — removida") : ""})</span>
                    </label>
                `).join("");
                suspBox.querySelectorAll(".leg-gen-susp-keep").forEach(chk => {
                    chk.onchange = () => {
                        if (chk.checked) this._suspeitasIgnoradas.add(chk.dataset.key);
                        else this._suspeitasIgnoradas.delete(chk.dataset.key);
                        this._recalcularPreview();
                    };
                });
            }
        }

        const btnApply = this._el("leg-gen-btn-apply");
        if (btnApply) btnApply.disabled = cues.length === 0;
    }

    aplicarNaTimeline() {
        if (!this._ultimoPreview || !this._ultimoPreview.cues?.length) return;
        const { cues, op, regras } = this._ultimoPreview;
        const opAtual = this._lerOpcoes();
        const fps = Number(TIMELINE_STATE.fps) || 24;
        let inOutRange = null;
        if (opAtual.faixa === "in_out" && Number.isFinite(TIMELINE_STATE.inFrame) && Number.isFinite(TIMELINE_STATE.outFrame) && TIMELINE_STATE.outFrame > TIMELINE_STATE.inFrame) {
            inOutRange = [TIMELINE_STATE.inFrame / fps, TIMELINE_STATE.outFrame / fps];
        }
        const escopoAtual = this._escopoRegeneracao(opAtual, inOutRange);
        const novosClipes = cuesParaClipes(cues, {
            fps,
            preset: this._presetDoModo(op.modo),
            modo: op.modo,
            idioma: op.idioma,
            regras,
        });
        const merge = mesclarRegeneracao(STATE.activeTimelineCuts || [], novosClipes, opAtual.regenMode, escopoAtual);
        if (typeof TIMELINE_STATE.addTextClips === "function") {
            TIMELINE_STATE.addTextClips(merge.adicionar, {
                trackName: "Legendas",
                replaceIds: merge.removerIds,
                updateOrfasIds: merge.orfasIds,
                limparOrfasIds: escopoAtual ? merge.naoOrfasIds : null,
            });
        }
        if (typeof window !== "undefined" && typeof window.showToast === "function") {
            const barradas = merge.barradasPorImportada
                ? ` ${merge.barradasPorImportada} de fora: já há legenda importada no mesmo trecho.` : "";
            window.showToast(`${merge.adicionar.length} legenda(s) aplicada(s) na timeline (Ctrl+Z desfaz tudo).${barradas}`,
                merge.adicionar.length || !barradas ? "success" : "info");
        }
        this.close();
    }

    _bindEvents() {
        const btnClose = this._el("leg-gen-btn-close");
        const btnCancel = this._el("leg-gen-btn-cancel");
        const btnPreview = this._el("leg-gen-btn-preview");
        const btnApply = this._el("leg-gen-btn-apply");
        if (btnClose) btnClose.onclick = () => this.close();
        if (btnCancel) btnCancel.onclick = () => this.close();
        if (btnPreview) btnPreview.onclick = () => this.gerarPrevia();
        if (btnApply) btnApply.onclick = () => this.aplicarNaTimeline();

        // Qualquer ajuste de regra recalcula instantaneamente a prévia se já carregada.
        [
            "leg-gen-mode", "leg-gen-libras", "leg-gen-regen-mode",
            "leg-gen-shift-frames", "leg-gen-max-cps", "leg-gen-snap-cuts",
            "leg-gen-avoid-gcs", "leg-gen-dash-dialogue", "leg-gen-speaker-tags",
            "leg-gen-filter-halluc", "leg-gen-discard-crumbs",
        ].forEach(id => {
            const el = this._el(id);
            if (el) el.addEventListener("change", () => this._recalcularPreview());
        });
        // Mudanças de faixa, auditoria de voz ou pistas podem exigir nova consulta ao servidor.
        ["leg-gen-range", "leg-gen-audit-voice"].forEach(id => {
            const el = this._el(id);
            if (el) el.addEventListener("change", () => this._aoMudarEscopoOuFontes());
        });
        const tracksBox = this._el("leg-gen-tracks");
        if (tracksBox) {
            tracksBox.addEventListener("change", (ev) => {
                if (ev?.target?.classList?.contains("leg-gen-track-chk")) {
                    this._aoMudarEscopoOuFontes();
                }
            });
        }
        // Trocar o idioma troca o ritmo máximo para o do idioma (max_cps ou max_cps_en).
        const langEl = this._el("leg-gen-lang");
        if (langEl) langEl.addEventListener("change", () => {
            this._sincronizarCpsComIdioma();
            this._recalcularPreview();
        });
    }
}

export const LEGENDAS_UI = new LegendasUIManager();
