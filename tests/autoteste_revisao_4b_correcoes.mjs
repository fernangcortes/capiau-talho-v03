// tests/autoteste_revisao_4b_correcoes.mjs — regressão dos itens 2, 3 e 4 da revisão do 4B.
import assert from "node:assert/strict";
import { estadoTitulo, palavrasKaraokeEfetivas } from "../src/ui/js/tituloRender.js";
import { mesclarRegeneracao, legendaNoEscopo, cuesParaClipes } from "../src/ui/js/legendaClipes.js";
import { regrasDasConfiguracoes, cpsParaIdioma } from "../src/ui/js/legendaConfig.js";
import { REGRAS_CLASSICAS_PADRAO, agruparClassico } from "../src/ui/js/legendaAgrupamento.js";
import { avaliarCue } from "../src/ui/js/legendaAvisos.js";
import { buildSequenceIndexRows, detectSubtitleStatus } from "../src/ui/js/sequenceIndex.js";

// ---------------------------------------------------------------- item 3
// Karaokê com texto editado de 3 para 4 palavras: a chave de estado precisa seguir os
// tempos redistribuídos (senão player e export nunca acendem a 4ª palavra).
{
    const clip = {
        type: "text", text: "eu sou a Virshna", in: 0, out: 3,
        legenda: { modo: "dinamica", palavras: [
            { t: "eu", i: 0, f: 1 }, { t: "sou", i: 1, f: 2 }, { t: "virginia", i: 2, f: 3 },
        ] },
    };
    const pal = palavrasKaraokeEfetivas(clip);
    assert.equal(pal.length, 4);
    assert.ok(Math.abs(pal[3].f - 3) < 1e-9, "redistribui na mesma janela");
    assert.equal(estadoTitulo(clip, 2.95).palavra, 3, "a 4ª palavra acende no fim");
    const indices = new Set();
    for (let t = 0; t < 3; t += 0.05) indices.add(estadoTitulo(clip, t).palavra);
    assert.deepEqual([...indices].sort(), [0, 1, 2, 3], "cada palavra tem o seu quadro-chave");

    // Mesmo número de palavras: tempos originais.
    const mesma = { ...clip, text: "eu sou Virshna" };
    assert.equal(estadoTitulo(mesma, 2.1).palavra, 2);
    // Título comum: as 7 chaves originais, sem `palavra`.
    assert.equal(Object.keys(estadoTitulo({ type: "text", text: "x", in: 0, out: 1 }, 0)).length, 7);
}

// ---------------------------------------------------------------- item 4
// Regenerar só IN–OUT ou só uma pista não apaga as legendas do resto.
{
    const leg = (id, ini, dur, vid, fIni, editada = false, chave = null) => ({
        id, type: "text", timeline_start: ini, in: 0, out: dur,
        legenda: { v: 1, chave: chave || `${vid}:${fIni}`, editada, orfa: false,
                   fonte: { video_id: vid, ini_s: fIni, fim_s: fIni + dur } },
    });
    const atuais = [
        { id: "gc", type: "text", text: "GC", timeline_start: 0, in: 0, out: 4 },
        leg("a_dentro", 10, 2, 551, 100),
        leg("a_fora", 30, 2, 551, 120),
        leg("ed_fora", 40, 2, 551, 130, true, "ed_fora_ch"),
        leg("b_outro_video", 11, 2, 777, 5),
    ];

    // Só IN–OUT [9, 15]: remove a_dentro e b_outro_video (meio cai na faixa), nada fora.
    const r1 = mesclarRegeneracao(atuais, [], "preservar_editadas", { inOutRange: [9, 15], fontes: null });
    assert.deepEqual(r1.removerIds.sort(), ["a_dentro", "b_outro_video"]);
    assert.deepEqual(r1.orfasIds, [], "editada fora do trecho não vira órfã");

    // Só a pista do vídeo 551, trecho de fonte [95, 125]: não toca o vídeo 777 nem 551@130.
    const r2 = mesclarRegeneracao(atuais, [], "preservar_editadas", { inOutRange: null, fontes: { "551": [[95, 125]] } });
    assert.deepEqual(r2.removerIds.sort(), ["a_dentro", "a_fora"]);
    assert.deepEqual(r2.orfasIds, []);

    // Modo substituir também respeita o escopo.
    const r3 = mesclarRegeneracao(atuais, [], "substituir", { inOutRange: [9, 15], fontes: null });
    assert.deepEqual(r3.removerIds.sort(), ["a_dentro", "b_outro_video"]);

    // Sem escopo: comportamento antigo (regenera tudo, editada sem fonte nova vira órfã).
    const r4 = mesclarRegeneracao(atuais, [], "preservar_editadas");
    assert.deepEqual(r4.removerIds.sort(), ["a_dentro", "a_fora", "b_outro_video"]);
    assert.deepEqual(r4.orfasIds, ["ed_fora"]);

    // Legenda sem fonte nunca entra num escopo por pista.
    assert.equal(legendaNoEscopo({ timeline_start: 0, in: 0, out: 1, legenda: {} }, { fontes: { "1": [[0, 9]] } }), false);
}

// ---------------------------------------------------------------- item 2
// _lerOpcoes() do diálogo "Gerar legendas" não pode lançar ReferenceError.
{
    const valores = {
        "leg-gen-mode": "dinamica", "leg-gen-lang": "pt-BR", "leg-gen-range": "in_out",
        "leg-gen-libras": "", "leg-gen-regen-mode": "substituir",
        "leg-gen-shift-frames": "2", "leg-gen-max-cps": "15",
    };
    const { LegendasUIManager } = await import("../src/ui/js/legendasUI.js");
    const Classe = LegendasUIManager;
    const inst = Object.create(Classe.prototype);
    inst.modal = {
        querySelector: (sel) => {
            const id = sel.replace(/^#/, "");
            return id in valores ? { value: valores[id], checked: true } : null;
        },
        querySelectorAll: () => [{ value: "A1" }],
    };
    const op = inst._lerOpcoes();
    assert.equal(op.regenMode, "substituir");
    assert.equal(op.modo, "dinamica");
    assert.equal(op.faixa, "in_out");
    assert.equal(op.deslocarQuadros, 2);
    assert.equal(op.maxCps, 15);
}


// ---------------------------------------------------------------- item 7
// As configurações legendas.* do painel chegam ao assistente.
{
    const vazio = regrasDasConfiguracoes({});
    assert.equal(vazio.classicas.cpl, REGRAS_CLASSICAS_PADRAO.cpl, "sem config = padrões antigos");
    assert.equal(vazio.classicas.pre_roll_quadros, REGRAS_CLASSICAS_PADRAO.pre_roll_quadros);
    assert.equal(cpsParaIdioma(vazio, "pt-BR"), 17);
    assert.equal(cpsParaIdioma(vazio, "en-US"), 20);

    const cfg = regrasDasConfiguracoes({
        "legendas.max_cpl": { value: 30, origin: "project" },
        "legendas.max_cps": { value: 15, origin: "global" },
        "legendas.max_cps_en": 22,
        "legendas.pre_roll_quadros": { value: 3 },
        "legendas.dinamico_max_palavras": { value: 2 },
        "legendas.snap_cortes": { value: false },
        "legendas.silencio_db": { value: -42 },
        "legendas.preset_classico": { value: "meu_preset" },
    });
    assert.equal(cfg.classicas.cpl, 30);
    assert.equal(cfg.classicas.pre_roll_quadros, 3);
    assert.equal(cfg.dinamicas.max_palavras, 2);
    assert.equal(cfg.dialogo.snapCortes, false);
    assert.equal(cfg.fonte.silencio_db, -42);
    assert.equal(cfg.presets.classica, "meu_preset");
    assert.equal(cpsParaIdioma(cfg, "pt-BR"), 15);
    assert.equal(cpsParaIdioma(cfg, "en"), 22);

    // O limite de caracteres configurado muda de fato a quebra das linhas.
    const fala = "isso aqui é uma frase razoavelmente comprida para testar a quebra de linha do agrupador".split(" ");
    const pals = fala.map((t, i) => ({ texto: t, ini: i * 0.3, fim: i * 0.3 + 0.25, falante: "A", conf: 1 }));
    const cues = agruparClassico(pals, { ...cfg.classicas, fps: 24, cps: 30 });
    assert.ok(cues.length > 0);
    for (const c of cues) for (const ln of c.linhas) assert.ok(ln.length <= 30, `linha > 30: "${ln}"`);
}

// ---------------------------------------------------------------- item 8
// Karaokê não polui "Leg. c/ aviso": blocos colados e curtos são o desenho.
{
    const F = 1 / 24;
    const curto = { ini: 0, fim: 0.4, texto: "eu sou a Virshna" };
    const prox = { ini: 0.4 + F };
    const classica = avaliarCue(curto, prox, { fps: 24 }).map(a => a.codigo);
    assert.ok(classica.includes("INTERVALO") && classica.includes("DUR_CURTA") && classica.includes("CPS_ALTO"));
    const dinamica = avaliarCue(curto, prox, { fps: 24, modo: "dinamica" }).map(a => a.codigo);
    assert.deepEqual(dinamica, [], "karaokê sem INTERVALO/DUR_CURTA/CPS_ALTO");
    // Sobreposição continua sendo erro no karaokê.
    assert.ok(avaliarCue(curto, { ini: 0.2 }, { fps: 24, modo: "dinamica" }).some(a => a.codigo === "SOBREPOE_PROXIMA"));

    const [clipDin] = cuesParaClipes([{ ini: 0, fim: 0.4, texto: "eu sou", palavras: [] }], { modo: "dinamica", regras: { cps: 17, dur_min: 0.83 } });
    assert.equal(clipDin.legenda.regras.modo, "dinamica");
    assert.equal(clipDin.legenda.regras.dur_min, undefined, "não grava regras clássicas no karaokê");
    // clipDin ocupa os quadros 0–10; a próxima entra no quadro 11 (1 quadro de folga).
    const st = detectSubtitleStatus(clipDin, { ...clipDin, timelineStartFrame: 11, timeline_start: 11 / 24 }, 24);
    assert.deepEqual(st.avisos, [], "karaokê colado sem avisos no índice");
    assert.equal(st.hasAlert, false, "índice não marca karaokê colado como aviso");
}

// ---------------------------------------------------------------- item 9
// Índice: a "próxima" é a próxima no tempo, e o corte de vídeo acende "PISCA CORTE".
{
    const leg = (id, ini, dur) => ({
        id, type: "text", track: "T1", textCategory: "subtitle", text: "Uma fala curta.",
        timeline_start: ini, in: 0, out: dur, legenda: { v: 1, modo: "classica", tipo: "fala" },
    });
    // Ordem de criação invertida: C (20 s) foi criada antes de A (0 s) e B (3 s).
    const A = leg("A", 0, 2.0), B = leg("B", 2.0 + 1 / 24, 2.0), C = leg("C", 20, 2.0);
    const video = { id: "v1", type: "video", track: "V1", timeline_start: 0, in: 0, out: 20.2, video_id: 1 };
    const rows = buildSequenceIndexRows({
        cuts: [C, video, A, B],
        tracks: [{ id: "V1", kind: "video" }, { id: "T1", kind: "text" }],
        fps: 24,
    });
    const linha = (id) => rows.find(r => r.targetId === id);
    assert.ok(linha("A") && linha("C"), "linhas das legendas existem");
    assert.match(String(linha("A").notes || ""), /Intervalo menor/, "A compara com B (1 quadro depois), não com C");
    assert.doesNotMatch(String(linha("C").notes || ""), /Intervalo|Sobrepõe/, "C é a última no tempo: sem próxima");
    assert.ok(linha("C").badges.some(b => b.text === "PISCA CORTE"), "corte de vídeo em 20,2 s acende PISCA CORTE em C");
    assert.ok(!linha("A").badges.some(b => b.text === "PISCA CORTE"), "A não atravessa corte");
}

// ---------------------------------------------------------------- Lote 1 T4 (#1, #2, #4 e CPS na prévia)
{
    const { LegendasUIManager } = await import("../src/ui/js/legendasUI.js");
    const { STATE } = await import("../src/ui/js/state.js");
    const { TIMELINE_STATE } = await import("../src/ui/js/timelineState.js");

    // #1: trocar regenMode após a prévia tem efeito em aplicarNaTimeline().
    const domValores = {
        "leg-gen-mode": "classica", "leg-gen-lang": "pt-BR", "leg-gen-range": "all",
        "leg-gen-libras": "", "leg-gen-regen-mode": "substituir",
        "leg-gen-shift-frames": "0", "leg-gen-max-cps": "20",
    };
    const tbody = { innerHTML: "", querySelectorAll: () => [] };
    const inst = Object.create(LegendasUIManager.prototype);
    inst.modal = {
        classList: { remove() {} },
        querySelector: (sel) => {
            const id = sel.replace(/^#/, "");
            if (id === "leg-gen-preview-body") return tbody;
            return id in domValores ? { value: domValores[id], checked: true } : null;
        },
        querySelectorAll: () => [{ value: "A1" }],
    };
    inst._fontesCache = { "1": { palavras: [] } };
    inst._fontesCobertura = { rangesByVideo: { "1": [[10, 20]] }, auditarVoz: false };
    inst._ultimoPreview = {
        cues: [{ ini: 0, fim: 2, texto: "Nova fala", video_id: 1, fonte_ini: 10, fonte_fim: 12 }],
        op: { modo: "classica", idioma: "pt-BR", regenMode: "substituir", trackIds: ["A1"] },
        regras: { cps: 20 },
        escopo: null,
    };
    inst._cfg = regrasDasConfiguracoes({});
    const oldCuts = STATE.activeTimelineCuts;
    const oldTracks = TIMELINE_STATE.tracks;
    const oldAdd = TIMELINE_STATE.addTextClips;
    const oldFps = TIMELINE_STATE.fps;
    let capturado = null;
    try {
        TIMELINE_STATE.fps = 24;
        TIMELINE_STATE.tracks = [{ id: "A1", kind: "audio" }, { id: "T1", kind: "text", name: "Legendas" }];
        STATE.activeTimelineCuts = [
            { id: "ed_1", type: "text", track: "T1", timeline_start: 0, in: 0, out: 2,
              legenda: { v: 1, modo: "classica", tipo: "fala", editada: true, chave: "1:10000:12000",
                         fonte: { video_id: 1, ini_s: 10, fim_s: 12, falante: "A" } } },
        ];
        TIMELINE_STATE.addTextClips = (adicionar, opts) => { capturado = { adicionar, opts }; };
        // Usuário trocou para preservar_editadas DEPOIS de gerar a prévia:
        domValores["leg-gen-regen-mode"] = "preservar_editadas";
        inst.aplicarNaTimeline();
        assert.deepEqual(capturado.opts.replaceIds, [], "#1: preservar_editadas após prévia não pode apagar editada");
        assert.equal(capturado.adicionar.length, 0, "#1: não duplica sobre a mesma chave editada");

        // Cobertura de cache (#1): ampliar faixa ou ativar auditar_voz invalida reuso.
        assert.equal(inst._cacheCobreFontes({ "1": [[10, 15]] }, false), true);
        assert.equal(inst._cacheCobreFontes({ "1": [[10, 25]] }, false), false);
        assert.equal(inst._cacheCobreFontes({ "1": [[10, 15]] }, true), false);
        assert.equal(inst._cacheCobreFontes({ "2": [[0, 5]] }, false), false);

        // #2: _coletarFontesAudio com speed != 1.0 (outFrame - inFrame = duração na timeline).
        STATE.activeTimelineCuts = [
            { id: "a_2x", type: "video", track: "A1", video_id: 10, speed: 2.0,
              timelineStartFrame: 0, timeline_start: 0, in: 10, out: 30, inFrame: 240, outFrame: 480 },
            { id: "a_05x", type: "video", track: "A1", video_id: 11, speed: 0.5,
              timelineStartFrame: 0, timeline_start: 0, in: 10, out: 20, inFrame: 240, outFrame: 720 },
        ];
        const fAll = inst._coletarFontesAudio(["A1"], null);
        assert.deepEqual(fAll.rangesByVideo["10"], [[10, 30]], "#2: speed 2.0x envia [10, 30]");
        assert.deepEqual(fAll.rangesByVideo["11"], [[10, 20]], "#2: speed 0.5x envia [10, 20]");
        const fIo = inst._coletarFontesAudio(["A1"], [0, 5]);
        assert.deepEqual(fIo.rangesByVideo["10"], [[10, 20]], "#2: speed 2.0x com IN-OUT [0, 5] envia [10, 20]");
        assert.deepEqual(fIo.rangesByVideo["11"], [[10, 12.5]], "#2: speed 0.5x com IN-OUT [0, 5] envia [10, 12.5]");
    } finally {
        STATE.activeTimelineCuts = oldCuts;
        TIMELINE_STATE.tracks = oldTracks;
        TIMELINE_STATE.addTextClips = oldAdd;
        TIMELINE_STATE.fps = oldFps;
    }

    // Cor CPS na prévia usa maxCps (ex.: 19 cps com maxCps=20 fica verde #34d399, não amarelo).
    inst._renderizarPreview([{ ini: 0, fim: 1, texto: "1234567890123456789" }], [[]], [], 20);
    assert.match(tbody.innerHTML, /color:#34d399/, "CPS 19 com limite 20 deve ficar verde");
    inst._renderizarPreview([{ ini: 0, fim: 1, texto: "1234567890123456789" }], [[]], [], 17);
    assert.match(tbody.innerHTML, /color:#facc15/, "CPS 19 com limite 17 deve ficar amarelo");

    // #4: mesclarRegeneracao não descarta fala nova por evento CC (som) ou outra voz/vídeo editados.
    const mkLeg = (id, ini, dur, extra = {}) => ({
        id, type: "text", timeline_start: ini, in: 0, out: dur,
        legenda: { v: 1, modo: "classica", tipo: "fala", editada: false, chave: id, ...extra },
    });
    const atuais4 = [
        mkLeg("cc_som", 10, 2, { tipo: "som", editada: true, chave: "som:10" }),
        mkLeg("ed_v2_fB", 10, 2, { editada: true, chave: "v2:10", fonte: { video_id: 2, ini_s: 10, fim_s: 12, falante: "B" } }),
        mkLeg("ed_v1_fB", 10, 2, { editada: true, chave: "v1B:10", fonte: { video_id: 1, ini_s: 10, fim_s: 12, falante: "B" } }),
        mkLeg("ed_v1_fA", 20, 2, { editada: true, chave: "v1A:20", fonte: { video_id: 1, ini_s: 20, fim_s: 22, falante: "A" } }),
    ];
    const novos4 = [
        mkLeg("nova_v1_fA_10", 10, 2, { fonte: { video_id: 1, ini_s: 10, fim_s: 12, falante: "A" } }),
        mkLeg("nova_v1_fA_20", 20, 2, { fonte: { video_id: 1, ini_s: 20, fim_s: 22, falante: "A" } }),
    ];
    const m4 = mesclarRegeneracao(atuais4, novos4, "preservar_editadas");
    assert.deepEqual(m4.adicionar.map(c => c.id), ["nova_v1_fA_10"], "#4: preserva fala paralela a CC/outro vídeo/outro falante e bloqueia mesma voz/vídeo");
}

console.log("OK autoteste_revisao_4b_correcoes.mjs (itens 2, 3, 4, 7, 8, 9 e Lote 1 T4)");
