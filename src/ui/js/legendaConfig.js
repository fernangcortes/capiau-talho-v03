// legendaConfig.js — Liga as configurações `legendas.*` do painel ao assistente de legendas.
//
// Antes, o assistente usava só REGRAS_*_PADRAO fixas: mudar max_cpl, max_cps, pre_roll etc.
// no painel não tinha efeito. Este módulo é puro (sem DOM nem rede): recebe os valores
// resolvidos de GET /api/settings e devolve as regras que o agrupamento, os avisos, a
// busca de fontes e a criação dos clipes usam.

import { REGRAS_CLASSICAS_PADRAO, REGRAS_DINAMICAS_PADRAO } from "./legendaAgrupamento.js";

/** Lê `values[chave]` aceitando `{ value, origin }` (GET /api/settings) ou o valor puro. */
function _ler(values, chave, padrao) {
    const bruto = values ? values[chave] : undefined;
    const v = (bruto && typeof bruto === "object" && "value" in bruto) ? bruto.value : bruto;
    if (v === undefined || v === null || v === "") return padrao;
    if (typeof padrao === "number") {
        const n = Number(v);
        return Number.isFinite(n) ? n : padrao;
    }
    if (typeof padrao === "boolean") return Boolean(v);
    return v;
}

/**
 * Converte os valores resolvidos das configurações nas regras do assistente.
 * Sem valores (ou com falha ao buscar), devolve exatamente os padrões antigos.
 */
export function regrasDasConfiguracoes(values = {}) {
    const C = REGRAS_CLASSICAS_PADRAO;
    const D = REGRAS_DINAMICAS_PADRAO;
    const snap = _ler(values, "legendas.snap_cortes", C.snap_cortes);
    const desviar = _ler(values, "legendas.desviar_gcs", C.desviar_gcs);
    const travessao = _ler(values, "legendas.dialogo_travessao", C.dialogo_travessao);
    const descartarMigalhas = _ler(values, "legendas.descartar_migalhas_corte", C.descartar_migalhas_corte);
    return {
        classicas: {
            cpl: _ler(values, "legendas.max_cpl", C.cpl),
            linhas: _ler(values, "legendas.max_linhas", C.linhas),
            dur_min: _ler(values, "legendas.dur_min_s", C.dur_min),
            dur_max: _ler(values, "legendas.dur_max_s", C.dur_max),
            gap_quadros: _ler(values, "legendas.intervalo_quadros", C.gap_quadros),
            pausa_dura_s: _ler(values, "legendas.pausa_dura_s", C.pausa_dura_s),
            pre_roll_quadros: _ler(values, "legendas.pre_roll_quadros", C.pre_roll_quadros),
            pos_roll_s: _ler(values, "legendas.pos_roll_s", C.pos_roll_s),
            emenda_buraco_s: _ler(values, "legendas.emenda_buraco_s", C.emenda_buraco_s),
            descartar_migalhas_corte: descartarMigalhas,
        },
        dinamicas: {
            max_palavras: _ler(values, "legendas.dinamico_max_palavras", D.max_palavras),
            pausa_s: _ler(values, "legendas.dinamico_pausa_s", D.pausa_s),
        },
        /** Ritmo máximo por idioma (o campo do diálogo começa com este valor). */
        cps: {
            padrao: _ler(values, "legendas.max_cps", C.cps),
            en: _ler(values, "legendas.max_cps_en", C.cps_en),
        },
        /** Estado inicial das caixas do diálogo. */
        dialogo: {
            snapCortes: snap,
            desviarGcs: desviar,
            dialogoTravessao: travessao,
            filtrarAlucinacao: _ler(values, "legendas.filtrar_alucinacao", true),
            auditarVoz: _ler(values, "legendas.auditar_voz", true),
            descartarMigalhas,
        },
        /** Parâmetros de POST /api/legendas/fonte. */
        fonte: {
            silencio_db: _ler(values, "legendas.silencio_db", -35.0),
            silencio_min_s: _ler(values, "legendas.silencio_min_s", 0.6),
        },
        presets: {
            classica: String(_ler(values, "legendas.preset_classico", "subtitle_documentario")),
            dinamica: String(_ler(values, "legendas.preset_dinamico", "subtitle_dinamica_palavra")),
        },
    };
}

/** Ritmo máximo para o idioma escolhido. */
export function cpsParaIdioma(cfg, idioma) {
    const en = String(idioma || "").toLowerCase().startsWith("en");
    return en ? cfg.cps.en : cfg.cps.padrao;
}
