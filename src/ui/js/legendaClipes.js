// legendaClipes.js — Converte cues em clipes de texto e mescla regenerações (Estágio 4B E3).

/**
 * Converte a saída de `agruparClassico` / `agruparDinamico` em clipes de texto prontos
 * para `TIMELINE_STATE.addTextClips()`.
 */
export function cuesParaClipes(cues, opcoes = {}) {
    const fps = Number(opcoes.fps) || 24;
    const modo = opcoes.modo === "dinamica" ? "dinamica" : "classica";
    const presetBase = opcoes.preset || (modo === "dinamica"
        ? {
            id: "subtitle_dinamica_palavra",
            fontFamily: "Montserrat",
            fontSize: 72,
            fontWeight: "800",
            fontStyle: "normal",
            color: "#ffffff",
            backgroundColor: "transparent",
            boxPadding: 0,
            boxBorderRadius: 0,
            alignment: "center",
            posX: 0,
            posY: 42,
            strokeWidth: 4,
            strokeColor: "#000000",
            lineHeight: 1.15,
        }
        : {
            id: "subtitle_documentario",
            fontFamily: "Inter",
            fontSize: 44,
            fontWeight: "600",
            fontStyle: "normal",
            color: "#ffffff",
            backgroundColor: "transparent",
            boxPadding: 0,
            boxBorderRadius: 0,
            alignment: "center",
            posX: 0,
            posY: 42,
            strokeWidth: 3,
            strokeColor: "#000000",
            lineHeight: 1.2,
        });
    const geradaEm = opcoes.geradaEm || new Date().toISOString();
    const idioma = opcoes.idioma || "pt-BR";
    const regrasSnapshot = opcoes.regras || {};
    const stamp = Date.now();

    return (cues || []).map((cue, idx) => {
        const startFrame = Math.max(0, Math.round(Number(cue.ini || 0) * fps));
        const endFrame = Math.max(startFrame + 1, Math.round(Number(cue.fim || 0) * fps));
        const durFrames = endFrame - startFrame;
        const texto = Array.isArray(cue.linhas) ? cue.linhas.join("\n") : String(cue.texto || "");
        const cueModo = cue.modo || modo;

        const legenda = {
            v: 1,
            modo: cueModo,
            tipo: cue.tipo || "fala",
            ancora: cue.ancora || (cue.posicao === "topo" ? "topo" : "baixo"),
            posicao: cue.posicao || "centro",
            idioma,
            falante_tag: cue.falante_tag || "",
            fonte: {
                video_id: cue.video_id ?? null,
                ini_s: Number(cue.fonte_ini ?? cue.ini ?? 0),
                fim_s: Number(cue.fonte_fim ?? cue.fim ?? 0),
                falante: cue.falante || "",
                min_conf: Number.isFinite(cue.min_conf) ? Number(cue.min_conf.toFixed(4)) : 1.0,
            },
            chave: cue.chave || `${cue.video_id ?? 0}:${Math.round((cue.fonte_ini ?? cue.ini ?? 0) * 1000)}:${Math.round((cue.fonte_fim ?? cue.fim ?? 0) * 1000)}`,
            editada: false,
            orfa: false,
            gerada_em: geradaEm,
            revisao: cue.revisao ? { ...cue.revisao } : { status: "pendente", tag: "", nota: "" },
            regras: {
                cpl: regrasSnapshot.cpl ?? 42,
                linhas: regrasSnapshot.linhas ?? 2,
                cps: regrasSnapshot.cps ?? 17,
                dur_min: regrasSnapshot.dur_min ?? (5 / 6),
                dur_max: regrasSnapshot.dur_max ?? 7.0,
                gap_quadros: regrasSnapshot.gap_quadros ?? 2,
            },
        };

        if (cueModo === "dinamica") {
            legenda.palavras = Array.isArray(cue.palavras)
                ? cue.palavras.map(p => ({ t: p.t, i: p.i, f: p.f }))
                : [];
            legenda.cores = cue.cores ? { ...cue.cores } : { ativa: "#facc15", apagada: "#ffffffb3" };
        }

        return {
            id: `leg_${stamp}_${String(idx + 1).padStart(4, "0")}`,
            type: "text",
            textCategory: "subtitle",
            presetId: presetBase.id,
            text: texto,
            subtext: "",
            fontFamily: presetBase.fontFamily,
            fontSize: cue.fontSize ?? presetBase.fontSize,
            fontWeight: presetBase.fontWeight,
            fontStyle: presetBase.fontStyle || "normal",
            color: presetBase.color,
            backgroundColor: presetBase.backgroundColor || "transparent",
            boxPadding: presetBase.boxPadding ?? 0,
            boxBorderRadius: presetBase.boxBorderRadius ?? 0,
            strokeWidth: presetBase.strokeWidth ?? 0,
            strokeColor: presetBase.strokeColor || "#000000",
            alignment: presetBase.alignment || "center",
            posX: presetBase.posX ?? 0,
            posY: presetBase.posY ?? 42,
            scale: 1.0,
            rotation: 0,
            opacity: 1.0,
            tracking: presetBase.tracking ?? 0,
            lineHeight: presetBase.lineHeight ?? 1.2,
            keyframes: {}, // presets de legenda são sem fade
            inFrame: 0,
            outFrame: durFrames,
            in: 0,
            out: durFrames / fps,
            timelineStartFrame: startFrame,
            timeline_start: startFrame / fps,
            link_id: null,
            pistaIndice: cue.pistaIndice || 0,
            legenda,
        };
    });
}

/**
 * Mescla uma regeneração de legendas com os clipes atuais da timeline.
 * - NUNCA toca clipes de texto sem `clip.legenda`.
 * - No modo `"preservar_editadas"`, mantém clipes `editada === true`, descarta novos clipes
 *   com a mesma `chave` (ou que sobreponham o mesmo intervalo), e marca `orfa = true` quando
 *   a fonte original não gerou mais nenhuma legenda correspondente.
 *
 * @returns {{ manter: Array, removerIds: string[], adicionar: Array, orfasIds: string[] }}
 */
export function mesclarRegeneracao(clipesAtuais, novosClipes, modo = "preservar_editadas") {
    const atuaisLeg = (clipesAtuais || []).filter(c => c && c.type === "text" && c.legenda);
    const novasChaves = new Set((novosClipes || []).map(c => c.legenda?.chave).filter(Boolean));

    if (modo === "substituir") {
        return {
            manter: [],
            removerIds: atuaisLeg.map(c => String(c.id)),
            adicionar: [...(novosClipes || [])],
            orfasIds: [],
        };
    }

    const editadas = atuaisLeg.filter(c => c.legenda.editada === true);
    const naoEditadas = atuaisLeg.filter(c => c.legenda.editada !== true);
    const chavesEditadas = new Set(editadas.map(c => c.legenda.chave).filter(Boolean));
    const orfasIds = [];

    const editadasAtualizadas = editadas.map(c => {
        const ehOrfa = Boolean(c.legenda.chave && !novasChaves.has(c.legenda.chave));
        if (ehOrfa) orfasIds.push(String(c.id));
        return {
            ...c,
            legenda: {
                ...c.legenda,
                orfa: ehOrfa,
            },
        };
    });

    const sobrepoeEditada = (novo) => {
        const nIni = Number(novo.timeline_start ?? 0);
        const nFim = nIni + Math.max(0, Number(novo.out ?? 0) - Number(novo.in ?? 0));
        return editadas.some(ed => {
            if (ed.legenda.chave && novo.legenda?.chave && ed.legenda.chave === novo.legenda.chave) return true;
            const eIni = Number(ed.timeline_start ?? 0);
            const eFim = eIni + Math.max(0, Number(ed.out ?? 0) - Number(ed.in ?? 0));
            return Math.min(nFim, eFim) - Math.max(nIni, eIni) > 0.08;
        });
    };

    const adicionar = (novosClipes || []).filter(novo => {
        if (novo.legenda?.chave && chavesEditadas.has(novo.legenda.chave)) return false;
        return !sobrepoeEditada(novo);
    });

    return {
        manter: editadasAtualizadas,
        removerIds: naoEditadas.map(c => String(c.id)),
        adicionar,
        orfasIds,
    };
}
