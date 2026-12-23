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
            // No karaokê as regras clássicas (dur_min 0,83 s, 17 cps) não se aplicam:
            // guardar só o que vale para ele, com `modo`, para o índice avaliar certo.
            regras: cueModo === "dinamica"
                ? {
                    modo: "dinamica",
                    linhas: regrasSnapshot.linhas ?? 2,
                    max_palavras: regrasSnapshot.max_palavras ?? 4,
                    pausa_s: regrasSnapshot.pausa_s ?? 0.15,
                    dur_max: regrasSnapshot.dur_max ?? 7.0,
                }
                : {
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
            posY: cue.posicao === "topo" ? -42 : (presetBase.posY ?? 42),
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

function _intervaloTimeline(c) {
    const ini = Number(c?.timeline_start ?? 0);
    return [ini, ini + Math.max(0, Number(c?.out ?? 0) - Number(c?.in ?? 0))];
}

/**
 * Diz se uma legenda existente está dentro do escopo de uma regeneração parcial.
 * - `inOutRange` ([ini, fim] em segundos da timeline): o MEIO da legenda precisa cair dentro.
 * - `fontes` ({ [video_id]: [[ini_s, fim_s], ...] }, como `_coletarFontesAudio`): quando
 *   presente, só pistas escolhidas contam; a legenda precisa vir de um desses vídeos e o
 *   trecho da fonte precisa sobrepor um dos intervalos.
 * Sem escopo (ou escopo vazio), tudo está dentro: é a regeneração completa.
 */
export function legendaNoEscopo(c, escopo = null) {
    if (!escopo) return true;
    const { inOutRange = null, fontes = null } = escopo;
    if (Array.isArray(inOutRange) && inOutRange.length === 2) {
        const [ini, fim] = _intervaloTimeline(c);
        const meio = (ini + fim) / 2;
        if (meio < Number(inOutRange[0]) || meio > Number(inOutRange[1])) return false;
    }
    if (fontes && typeof fontes === "object") {
        const vid = c?.legenda?.fonte?.video_id;
        if (vid === null || vid === undefined) return false;
        const faixas = fontes[String(vid)];
        if (!Array.isArray(faixas) || faixas.length === 0) return false;
        const fIni = Number(c.legenda.fonte.ini_s ?? 0);
        const fFim = Number(c.legenda.fonte.fim_s ?? fIni);
        const sobrepoe = faixas.some(([a, b]) => Math.min(fFim, Number(b)) - Math.max(fIni, Number(a)) > 0
            || (fFim === fIni && fIni >= Number(a) && fIni <= Number(b)));
        if (!sobrepoe) return false;
    }
    return true;
}

/**
 * Mescla uma regeneração de legendas com os clipes atuais da timeline.
 * - NUNCA toca clipes de texto sem `clip.legenda`.
 * - Só mexe nas legendas dentro do `escopo` (IN–OUT e/ou pistas escolhidas; ver
 *   `legendaNoEscopo`). Legendas fora dele ficam intactas, inclusive a marca de órfã.
 * - No modo `"preservar_editadas"`, mantém clipes `editada === true`, descarta novos clipes
 *   com a mesma `chave` (ou que sobreponham o mesmo intervalo), e marca `orfa = true` quando
 *   a fonte original não gerou mais nenhuma legenda correspondente.
 * - Legenda importada de outro editor (`legenda.origem === "importada"`) nunca sai, nem no modo
 *   `"substituir"`: não vem de uma fala, então não há como refazê-la. A nova do mesmo idioma que
 *   cairia em cima dela não entra e conta em `barradasPorImportada`.
 *
 * @returns {{ manter: Array, removerIds: string[], adicionar: Array, orfasIds: string[], naoOrfasIds: string[], barradasPorImportada: number }}
 */
export function mesclarRegeneracao(clipesAtuais, novosClipes, modo = "preservar_editadas", escopo = null) {
    const todasLeg = (clipesAtuais || []).filter(c => c && c.type === "text" && c.legenda);
    const atuaisLeg = todasLeg.filter(c => legendaNoEscopo(c, escopo));
    const novasChaves = new Set((novosClipes || []).map(c => c.legenda?.chave).filter(Boolean));

    const ehImportada = c => c.legenda.origem === "importada";
    const importadas = todasLeg.filter(ehImportada);
    const idiomaBase = c => String(c?.legenda?.idioma || "").split("-")[0].toLowerCase();
    const outroIdioma = (a, b) => Boolean(idiomaBase(a) && idiomaBase(b) && idiomaBase(a) !== idiomaBase(b));
    const sobrepoeImportada = (novo) => {
        const [nIni, nFim] = _intervaloTimeline(novo);
        return importadas.some(imp => {
            if (outroIdioma(imp, novo) || novo?.legenda?.tipo === "som") return false;
            const [iIni, iFim] = _intervaloTimeline(imp);
            return Math.min(nFim, iFim) - Math.max(nIni, iIni) > 0.08;
        });
    };
    const livres = (novosClipes || []).filter(novo => !sobrepoeImportada(novo));
    const barradasPorImportada = (novosClipes || []).length - livres.length;

    if (modo === "substituir") {
        return {
            manter: atuaisLeg.filter(ehImportada),
            removerIds: atuaisLeg.filter(c => !ehImportada(c)).map(c => String(c.id)),
            adicionar: livres,
            orfasIds: [],
            naoOrfasIds: [],
            barradasPorImportada,
        };
    }

    const editadas = atuaisLeg.filter(c => c.legenda.editada === true || ehImportada(c));
    const naoEditadas = atuaisLeg.filter(c => !editadas.includes(c));
    const chavesEditadas = new Set(editadas.map(c => c.legenda.chave).filter(Boolean));
    const orfasIds = [];
    const naoOrfasIds = [];

    const editadasAtualizadas = editadas.map(c => {
        const ehOrfa = Boolean(c.legenda.chave && !novasChaves.has(c.legenda.chave));
        (ehOrfa ? orfasIds : naoOrfasIds).push(String(c.id));
        return {
            ...c,
            legenda: {
                ...c.legenda,
                orfa: ehOrfa,
            },
        };
    });

    // Colisão de tempo vale contra QUALQUER editada (mesmo fora do escopo) da mesma voz/pista:
    // um evento CC ("som") ou a edição de outro vídeo/falante não pode descartar falas paralelas.
    const _mesmaVozOuPista = (ed, novo) => {
        const edTipo = ed?.legenda?.tipo || "fala";
        const novoTipo = novo?.legenda?.tipo || "fala";
        if (edTipo !== novoTipo) return false;
        const edVid = ed?.legenda?.fonte?.video_id;
        const novoVid = novo?.legenda?.fonte?.video_id;
        if (edVid !== null && edVid !== undefined && novoVid !== null && novoVid !== undefined) {
            if (String(edVid) !== String(novoVid)) return false;
            const edFal = String(ed?.legenda?.fonte?.falante || "").trim();
            const novoFal = String(novo?.legenda?.fonte?.falante || "").trim();
            if (edFal && novoFal && edFal !== novoFal) return false;
            return true;
        }
        return (novo?.pistaIndice || 0) !== 1;
    };
    const todasEditadas = todasLeg.filter(c => c.legenda.editada === true && !ehImportada(c));
    const sobrepoeEditada = (novo) => {
        const [nIni, nFim] = _intervaloTimeline(novo);
        return todasEditadas.some(ed => {
            if (ed.legenda.chave && novo.legenda?.chave && ed.legenda.chave === novo.legenda.chave) return true;
            if (!_mesmaVozOuPista(ed, novo)) return false;
            const [eIni, eFim] = _intervaloTimeline(ed);
            return Math.min(nFim, eFim) - Math.max(nIni, eIni) > 0.08;
        });
    };

    const adicionar = livres.filter(novo => {
        if (novo.legenda?.chave && chavesEditadas.has(novo.legenda.chave)) return false;
        return !sobrepoeEditada(novo);
    });

    return {
        manter: editadasAtualizadas,
        removerIds: naoEditadas.map(c => String(c.id)),
        adicionar,
        orfasIds,
        naoOrfasIds,
        barradasPorImportada,
    };
}
