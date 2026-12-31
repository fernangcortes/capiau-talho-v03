// vocabularioUI.js — Faixa de vocabulário, nomes suspeitos e helpers puros (Bloco 4G.3).
//
// Zero `title` nativo (sempre `data-tooltip`) e escape HTML em todo texto vindo da API.

import { CapIAuAPI } from "./api.js";

function _esc(s) {
    return String(s ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function _fmtTc(sec) {
    const s = Math.max(0, Number(sec) || 0);
    const m = Math.floor(s / 60);
    const r = (s % 60).toFixed(2).padStart(5, "0");
    return `${String(m).padStart(2, "0")}:${r}`;
}

/**
 * Resume contagens de correções aplicadas, nomes suspeitos e correções desfeitas.
 * Helper puro testável em Node.
 */
export function formatarResumoVocabulario(dados = {}) {
    const aplicadas = Array.isArray(dados?.aplicadas) ? dados.aplicadas : [];
    const sugeridas = Array.isArray(dados?.sugeridas) ? dados.sugeridas : [];
    const desfeitas = Array.isArray(dados?.desfeitas) ? dados.desfeitas : [];
    const nAp = aplicadas.length;
    const nSu = sugeridas.length;
    const nDe = desfeitas.length;

    const partes = [];
    if (nAp > 0) partes.push(`${nAp} ${nAp === 1 ? "correção aplicada" : "correções aplicadas"}`);
    if (nSu > 0) partes.push(`${nSu} ${nSu === 1 ? "nome suspeito" : "nomes suspeitos"}`);
    if (partes.length === 0) {
        return {
            totalAplicadas: nAp,
            totalSugeridas: nSu,
            totalDesfeitas: nDe,
            texto: nDe > 0
                ? `${nDe} ${nDe === 1 ? "correção desfeita" : "correções desfeitas"}`
                : "Nenhuma correção ou nome suspeito",
        };
    }
    return {
        totalAplicadas: nAp,
        totalSugeridas: nSu,
        totalDesfeitas: nDe,
        texto: partes.join(" · "),
    };
}

/**
 * Vincula nomes suspeitos (em tempo de fonte, por vídeo) a um cue da timeline.
 *
 * Aceita `cue.palavras` com `{ video_id, fonte_ini|start_time, fonte_fim|end_time }`
 * ou fallback por `[cue.video_id, cue.fonte_ini ?? cue.ini, cue.fonte_fim ?? cue.fim]`.
 * Helper puro testável em Node.
 */
export function vincularSuspeitasAoCue(cue, nomesSuspeitosPorVideo = {}) {
    if (!cue || !nomesSuspeitosPorVideo) return [];
    const palavras = Array.isArray(cue.palavras) && cue.palavras.length > 0
        ? cue.palavras
        : null;

    const faixas = [];
    if (palavras) {
        for (const w of palavras) {
            const vid = w?.video_id;
            const ini = Number(w?.fonte_ini ?? w?.start_time);
            const fim = Number(w?.fonte_fim ?? w?.end_time);
            if (vid === undefined || vid === null || !Number.isFinite(ini) || !Number.isFinite(fim)) continue;
            faixas.push({ vid: String(vid), ini, fim: Math.max(ini, fim) });
        }
    } else if (cue.video_id !== undefined && cue.video_id !== null) {
        const ini = Number(cue.fonte_ini ?? cue.ini ?? 0);
        const fim = Number(cue.fonte_fim ?? cue.fim ?? ini);
        if (Number.isFinite(ini) && Number.isFinite(fim)) {
            faixas.push({ vid: String(cue.video_id), ini, fim: Math.max(ini, fim) });
        }
    }

    if (faixas.length === 0) return [];
    const tol = 0.05;
    const vistos = new Set();
    const encontrados = [];

    for (const fx of faixas) {
        const lista = nomesSuspeitosPorVideo[fx.vid];
        if (!Array.isArray(lista) || lista.length === 0) continue;
        for (const s of lista) {
            const sIni = Number(s?.start_time ?? s?.ini);
            const sFim = Number(s?.end_time ?? s?.fim ?? sIni);
            if (!Number.isFinite(sIni) || !Number.isFinite(sFim)) continue;
            const sobrepoe = Math.max(sIni, fx.ini) <= Math.min(Math.max(sIni, sFim), fx.fim) + tol;
            if (!sobrepoe) continue;
            const chave = `${fx.vid}:${sIni.toFixed(3)}:${String(s?.antes ?? "")}:${String(s?.depois ?? "")}`;
            if (vistos.has(chave)) continue;
            vistos.add(chave);
            encontrados.push({ ...s, video_id: s?.video_id ?? (Number.isFinite(Number(fx.vid)) ? Number(fx.vid) : fx.vid) });
        }
    }
    return encontrados;
}

/**
 * Monta HTML de uma proposta inline de confirmação de regra de vocabulário.
 */
export function _markupPropostaRegra(prop) {
    if (!prop) return "";
    const antes = _esc(prop.antes);
    const depois = _esc(prop.depois);
    const total = Number(prop.total_aceites_par) || 2;
    return `
        <div class="vocab-rule-prompt" data-antes="${antes}" data-depois="${depois}">
            <span>Você trocou <strong>${antes}</strong> → <strong>${depois}</strong> (${total}×). Salvar como regra automática do projeto?</span>
            <div class="vocab-actions">
                <button type="button" class="vocab-btn vocab-btn-primary vocab-btn-confirm-rule" data-tooltip="Salva a regra no vocabulário deste projeto para futuras transcrições">Salvar regra</button>
                <button type="button" class="vocab-btn vocab-btn-dismiss-rule" data-tooltip="Fecha este aviso sem criar regra permanente">Agora não</button>
            </div>
        </div>
    `;
}

// A faixa nasce recolhida para não empurrar as falas para fora da tela. Aberta pelo usuário,
// continua aberta naquele vídeo, inclusive depois de cada decisão (que redesenha a faixa).
let videoComFaixaAberta = null;

/**
 * Renderiza a faixa compacta colapsável de vocabulário e nomes suspeitos para um vídeo.
 *
 * @param {HTMLElement} containerEl
 * @param {number|string} videoId
 * @param {object} [opts]
 * @param {Function} [opts.onMutated] callback após desfazer/decidir/confirmar
 * @param {number|null} [opts.projectId] override de project_id
 * @param {object|null} [opts.dadosPrecarregados] evita GET inicial quando fornecido
 */
export async function renderVocabularioBar(containerEl, videoId, { onMutated, projectId = null, dadosPrecarregados = null } = {}) {
    if (!containerEl || !videoId) return;

    let dados = dadosPrecarregados;
    if (!dados) {
        try {
            dados = await CapIAuAPI.fetchVocabularioCorrecoesVideo(videoId);
        } catch (err) {
            containerEl.innerHTML = `<div class="vocab-bar vocab-bar-erro">Falha ao carregar vocabulário: ${_esc(err?.message || err)}</div>`;
            return;
        }
    }

    const pid = projectId ?? dados?.project_id ?? null;
    const aplicadas = Array.isArray(dados?.aplicadas) ? dados.aplicadas : [];
    const sugeridas = Array.isArray(dados?.sugeridas) ? dados.sugeridas : [];
    const desfeitas = Array.isArray(dados?.desfeitas) ? dados.desfeitas : [];
    const resumo = formatarResumoVocabulario({ aplicadas, sugeridas, desfeitas });

    let propostaRegra = null;

    const pintar = () => {
        const aberta = String(videoComFaixaAberta) === String(videoId) || Boolean(propostaRegra);
        const htmlSuspeitas = sugeridas.map((s, idx) => `
            <div class="vocab-item vocab-item-suspeita" data-idx="${idx}">
                <div class="vocab-item-info">
                    <span class="vocab-tc">${_fmtTc(s.start_time)}</span>
                    <span class="vocab-antes">${_esc(s.antes)}</span>
                    <span class="vocab-seta">→</span>
                    <span class="vocab-depois">${_esc(s.depois)}</span>
                    ${s.motivo ? `<span class="vocab-motivo">${_esc(s.motivo)}</span>` : ""}
                </div>
                <div class="vocab-actions">
                    <button type="button" class="vocab-btn vocab-btn-primary vocab-act-decidir" data-acao="trocar_aqui" data-idx="${idx}" aria-label="Trocar aqui" data-tooltip="Trocar apenas esta ocorrência no vídeo">Aqui</button>
                    <button type="button" class="vocab-btn vocab-act-decidir" data-acao="trocar_todas" data-idx="${idx}" aria-label="Trocar em todas" data-tooltip="Trocar todas as ocorrências iguais no projeto">Todas</button>
                    <button type="button" class="vocab-btn vocab-act-decidir" data-acao="manter" data-idx="${idx}" data-tooltip="Manter a grafia original apenas neste ponto">Manter</button>
                    <button type="button" class="vocab-btn vocab-btn-muted vocab-act-decidir" data-acao="nao_e_nome" data-idx="${idx}" data-tooltip="Ignorar esta palavra nas sugestões futuras (não é nome próprio)">Não é nome</button>
                </div>
            </div>
        `).join("");

        const htmlAplicadas = aplicadas.map(c => `
            <div class="vocab-item vocab-item-aplicada" data-correcao-id="${_esc(c.id)}">
                <div class="vocab-item-info">
                    <span class="vocab-tc">${_fmtTc(c.start_time)}</span>
                    <span class="vocab-antes">${_esc(c.antes)}</span>
                    <span class="vocab-seta">→</span>
                    <span class="vocab-depois">${_esc(c.depois)}</span>
                    ${c.origem || c.regra ? `<span class="vocab-motivo">${_esc(c.origem || c.regra)}</span>` : ""}
                </div>
                <div class="vocab-actions">
                    <button type="button" class="vocab-btn vocab-btn-undo" data-correcao-id="${_esc(c.id)}" data-tooltip="Restaurar a palavra original desta correção automática">Desfazer</button>
                </div>
            </div>
        `).join("");

        containerEl.innerHTML = `
            <details class="vocab-bar" ${aberta ? "open" : ""}>
                <summary class="vocab-bar-summary">
                    <span class="vocab-bar-title"><i class="fa-solid fa-spell-check"></i> Vocabulário</span>
                    <span class="vocab-bar-count">${_esc(resumo.texto)}</span>
                </summary>
                <div class="vocab-bar-body">
                    ${_markupPropostaRegra(propostaRegra)}
                    ${sugeridas.length ? `<div class="vocab-group"><div class="vocab-group-label">Nomes suspeitos</div>${htmlSuspeitas}</div>` : ""}
                    ${aplicadas.length ? `<div class="vocab-group"><div class="vocab-group-label">Correções aplicadas</div>${htmlAplicadas}</div>` : ""}
                    ${!sugeridas.length && !aplicadas.length ? `<div class="vocab-empty">Nenhuma correção pendente neste vídeo.</div>` : ""}
                </div>
            </details>
        `;

        containerEl.querySelector(".vocab-bar-summary").addEventListener("click", (e) => {
            videoComFaixaAberta = e.currentTarget.parentElement.open ? null : videoId; // o clique ainda vai alternar
        });

        containerEl.querySelectorAll(".vocab-act-decidir").forEach(btn => {
            btn.addEventListener("click", async () => {
                const idx = Number(btn.dataset.idx);
                const acao = btn.dataset.acao;
                const item = sugeridas[idx];
                if (!item || !acao) return;
                btn.disabled = true;
                try {
                    const resp = await CapIAuAPI.decidirNomeSuspeito({
                        project_id: pid,
                        video_id: Number(videoId),
                        start_time: item.start_time,
                        end_time: item.end_time,
                        antes: item.antes,
                        depois: item.depois,
                        acao,
                        ...(item.correcao_id !== undefined && item.correcao_id !== null ? { correcao_id: item.correcao_id } : {}),
                    });
                    if (resp?.propor_regra === true) {
                        propostaRegra = {
                            project_id: pid,
                            antes: item.antes,
                            depois: item.depois,
                            total_aceites_par: resp.total_aceites_par,
                        };
                    }
                    if (typeof onMutated === "function") await onMutated(resp);
                    if (propostaRegra) {
                        const atualizado = await CapIAuAPI.fetchVocabularioCorrecoesVideo(videoId).catch(() => null);
                        if (atualizado) {
                            aplicadas.splice(0, aplicadas.length, ...(atualizado.aplicadas || []));
                            sugeridas.splice(0, sugeridas.length, ...(atualizado.sugeridas || []));
                        }
                        pintar();
                    } else {
                        await renderVocabularioBar(containerEl, videoId, { onMutated, projectId: pid });
                    }
                } catch (err) {
                    btn.disabled = false;
                    if (typeof window !== "undefined" && typeof window.showToast === "function") {
                        window.showToast(`Falha ao aplicar decisão: ${err?.message || err}`, "error");
                    }
                }
            });
        });

        containerEl.querySelectorAll(".vocab-btn-undo").forEach(btn => {
            btn.addEventListener("click", async () => {
                const correcaoId = Number(btn.dataset.correcaoId);
                if (!Number.isFinite(correcaoId)) return;
                btn.disabled = true;
                try {
                    const resp = await CapIAuAPI.desfazerCorrecaoVocabulario(correcaoId);
                    if (typeof onMutated === "function") await onMutated(resp);
                    await renderVocabularioBar(containerEl, videoId, { onMutated, projectId: pid });
                } catch (err) {
                    btn.disabled = false;
                    if (typeof window !== "undefined" && typeof window.showToast === "function") {
                        window.showToast(`Falha ao desfazer correção: ${err?.message || err}`, "error");
                    }
                }
            });
        });

        const btnConfirmRule = containerEl.querySelector(".vocab-btn-confirm-rule");
        if (btnConfirmRule && propostaRegra) {
            btnConfirmRule.addEventListener("click", async () => {
                btnConfirmRule.disabled = true;
                try {
                    const resp = await CapIAuAPI.confirmarRegraVocabulario({
                        project_id: propostaRegra.project_id,
                        antes: propostaRegra.antes,
                        depois: propostaRegra.depois,
                    });
                    propostaRegra = null;
                    if (typeof onMutated === "function") await onMutated(resp);
                    pintar();
                } catch (err) {
                    btnConfirmRule.disabled = false;
                    if (typeof window !== "undefined" && typeof window.showToast === "function") {
                        window.showToast(`Falha ao salvar regra: ${err?.message || err}`, "error");
                    }
                }
            });
        }

        const btnDismissRule = containerEl.querySelector(".vocab-btn-dismiss-rule");
        if (btnDismissRule) {
            btnDismissRule.addEventListener("click", () => {
                propostaRegra = null;
                pintar();
            });
        }
    };

    pintar();
}
