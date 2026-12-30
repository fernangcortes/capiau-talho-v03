// legendaAvisos.js — Avaliação pura de qualidade e sincronia de legendas (Estágio 4B).
//
// Códigos emitidos:
//   CPL, LINHAS, CPS_ALTO, DUR_CURTA, DUR_LONGA, INTERVALO,
//   SOBREPOE_PROXIMA, SAI_ANTES_FALA, PISCA_CORTE,
//   INICIO_ADIANTADO, FIM_SUSPEITO, CC_NAO_CABE, NOME_SUSPEITO.

import { REGRAS_CLASSICAS_PADRAO, quebrarLinhas } from "./legendaAgrupamento.js";

/**
 * Avalia um cue de legenda contra as regras de leitura e sincronia.
 *
 * @param {object} cue `{ ini, fim, texto|linhas, ini_fala?, fim_fala?, falante_tag?, suspeitas?, inicio_sugerido_tl? }`
 * @param {object|null} [proxCue] próximo cue na mesma pista
 * @param {object} [regrasIn]
 * @param {object} [contexto] `{ cortesVideo?: number[] }`
 * @returns {Array<{ codigo: string, nivel: "warn"|"error", mensagem: string }>}
 */
export function avaliarCue(cue, proxCue = null, regrasIn = {}, contexto = {}) {
    const regras = { ...REGRAS_CLASSICAS_PADRAO, ...regrasIn };
    const fps = Number(regras.fps) || 24;
    const F = 1 / fps;
    const gapMin = Math.max(1, Number(regras.gap_quadros) || 2) * F;
    // Karaokê (modo dinâmico): blocos curtos e colados (fim = próximo início − 1 quadro)
    // são o desenho, e o texto acompanha a fala palavra a palavra. INTERVALO, DUR_CURTA e
    // CPS_ALTO só poluiriam o filtro "Leg. c/ aviso"; sobreposição e corte continuam valendo.
    const dinamica = regras.modo === "dinamica" || cue?.modo === "dinamica";

    const linhas = Array.isArray(cue?.linhas)
        ? cue.linhas.map(String)
        : String(cue?.texto || "").split("\n");
    const textoPlano = linhas.join(" ").trim();
    const chars = linhas.reduce((acc, ln) => acc + ln.length, 0) + Math.max(0, linhas.length - 1);
    const ini = Number(cue?.ini ?? 0);
    const fim = Number(cue?.fim ?? ini);
    const dur = Math.max(0, fim - ini);
    const avisos = [];

    // CPL e número de linhas
    for (let i = 0; i < linhas.length; i++) {
        if (linhas[i].length > regras.cpl) {
            avisos.push({
                codigo: "CPL",
                nivel: "error",
                mensagem: `Linha ${i + 1} com ${linhas[i].length} caracteres (máx. ${regras.cpl}).`,
            });
        }
    }
    if (linhas.length > regras.linhas) {
        avisos.push({
            codigo: "LINHAS",
            nivel: "error",
            mensagem: `Legenda com ${linhas.length} linhas (máx. ${regras.linhas}).`,
        });
    }

    // CPS (velocidade de leitura)
    if (!dinamica && dur > 1e-4 && chars > 0) {
        const cps = chars / dur;
        if (cps > 20) {
            avisos.push({
                codigo: "CPS_ALTO",
                nivel: "error",
                mensagem: `Ritmo muito alto: ${cps.toFixed(1)} cps (máx. ${regras.cps}; erro acima de 20).`,
            });
        } else if (cps > regras.cps + 0.5) {
            avisos.push({
                codigo: "CPS_ALTO",
                nivel: "warn",
                mensagem: `Ritmo acima do limite: ${cps.toFixed(1)} cps (máx. ${regras.cps}).`,
            });
        }
    }

    // Duração mínima e máxima
    if (!dinamica && dur < regras.dur_min - 1e-3) {
        avisos.push({
            codigo: "DUR_CURTA",
            nivel: "warn",
            mensagem: `Duração curta: ${dur.toFixed(2)} s (mín. ${regras.dur_min.toFixed(2)} s).`,
        });
    }
    if (dur > regras.dur_max + 1e-3) {
        avisos.push({
            codigo: "DUR_LONGA",
            nivel: "warn",
            mensagem: `Duração longa: ${dur.toFixed(2)} s (máx. ${regras.dur_max.toFixed(2)} s).`,
        });
    }

    // Intervalo e sobreposição com o próximo cue na mesma pista
    if (proxCue) {
        const proxIni = Number(proxCue.ini ?? 0);
        const gap = proxIni - fim;
        if (gap < -1e-3) {
            avisos.push({
                codigo: "SOBREPOE_PROXIMA",
                nivel: "error",
                mensagem: `Sobrepõe a próxima legenda em ${Math.abs(gap).toFixed(2)} s.`,
            });
        } else if (!dinamica && gap < gapMin - 0.002) {
            avisos.push({
                codigo: "INTERVALO",
                nivel: "warn",
                mensagem: `Intervalo menor que ${regras.gap_quadros} quadros (${gap.toFixed(3)} s).`,
            });
        }
    }

    // Saída antes do fim da fala quando havia espaço livre
    if (Number.isFinite(cue?.fim_fala)) {
        const proxIni = proxCue ? Number(proxCue.ini ?? 1e9) : 1e9;
        if (fim < cue.fim_fala - 0.05 && proxIni - fim > gapMin + 0.01) {
            avisos.push({
                codigo: "SAI_ANTES_FALA",
                nivel: "warn",
                mensagem: `Sai em ${fim.toFixed(2)} s antes da fala terminar (${cue.fim_fala.toFixed(2)} s) — divida o bloco.`,
            });
        }
    }

    // Pisca perto de corte de vídeo
    const cortes = Array.isArray(contexto?.cortesVideo) ? contexto.cortesVideo : [];
    for (const corte of cortes) {
        if ((ini + 0.04 < corte && corte < ini + 0.45) || (fim - 0.45 < corte && corte < fim - 0.04)) {
            avisos.push({
                codigo: "PISCA_CORTE",
                nivel: "warn",
                mensagem: `Atravessa corte de vídeo em ${corte.toFixed(2)} s por poucos quadros.`,
            });
            break;
        }
    }

    // Suspeitas de sincronia vindas do backend (`alucinacao.py`)
    const suspeitas = Array.isArray(cue?.suspeitas) ? cue.suspeitas : [];
    if (suspeitas.includes("INICIO_ADIANTADO")) {
        const extra = Number.isFinite(cue?.inicio_sugerido_tl)
            ? ` Sugestão: ${cue.inicio_sugerido_tl.toFixed(2)} s.`
            : "";
        avisos.push({
            codigo: "INICIO_ADIANTADO",
            nivel: "warn",
            mensagem: `Possível início adiantado do ASR.${extra}`,
        });
    }
    if (suspeitas.includes("FIM_SUSPEITO")) {
        avisos.push({
            codigo: "FIM_SUSPEITO",
            nivel: "warn",
            mensagem: "Palavra curta com fim esticado no ASR; confira na onda de áudio.",
        });
    }

    // CC/LSE: tag de falante + texto precisa caber em 2 × cpl
    const tag = String(cue?.falante_tag || "").trim();
    if (tag && textoPlano) {
        const comTag = `${tag} ${textoPlano}`;
        const primeiraComTag = `${tag} ${linhas[0] || ""}`;
        if (primeiraComTag.length > regras.cpl && quebrarLinhas(comTag, regras.cpl, regras.linhas) === null) {
            avisos.push({
                codigo: "CC_NAO_CABE",
                nivel: "warn",
                mensagem: `Com identificação ${tag}, o texto não cabe em ${regras.linhas}×${regras.cpl}.`,
            });
        }
    }

    // Nomes próprios suspeitos vindos do vocabulário do projeto (bloco 4G)
    const nomesSuspeitos = Array.isArray(cue?.nomes_suspeitos) ? cue.nomes_suspeitos : [];
    if (nomesSuspeitos.length > 0) {
        const pares = nomesSuspeitos
            .map(n => {
                const antes = String(n?.antes ?? "").trim();
                const depois = String(n?.depois ?? "").trim();
                return depois ? `"${antes}" → "${depois}"` : `"${antes}"`;
            })
            .filter(Boolean)
            .join(", ");
        avisos.push({
            codigo: "NOME_SUSPEITO",
            nivel: "warn",
            mensagem: `Possível nome próprio incorreto: ${pares || `${nomesSuspeitos.length} ocorrência(s)`}.`,
        });
    }

    return avisos;
}

/** Métricas rápidas de leitura de um cue (para UI e Índice 4B-idx). */
export function metricasCue(cue) {
    const linhas = Array.isArray(cue?.linhas)
        ? cue.linhas.map(String)
        : String(cue?.texto || "").split("\n");
    const chars = linhas.reduce((acc, ln) => acc + ln.length, 0) + Math.max(0, linhas.length - 1);
    const dur = Math.max(0, Number(cue?.fim ?? 0) - Number(cue?.ini ?? 0));
    return {
        linhas: linhas.length,
        maxLinha: linhas.reduce((m, ln) => Math.max(m, ln.length), 0),
        chars,
        dur,
        cps: dur > 1e-4 ? chars / dur : 0,
    };
}
