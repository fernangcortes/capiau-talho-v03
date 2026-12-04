// Autoteste de timelineFaixa.js e operacoes de edicao de faixas de automacao na timeline.
// Execucao: node tests/autoteste_audio_automacao.mjs

import assert from "node:assert/strict";

globalThis.window = globalThis;
globalThis.addEventListener = globalThis.addEventListener || (() => {});
globalThis.removeEventListener = globalThis.removeEventListener || (() => {});
globalThis.localStorage = {
    _data: {},
    getItem(k) { return this._data[k] || null; },
    setItem(k, v) { this._data[k] = String(v); },
    removeItem(k) { delete this._data[k]; },
    clear() { this._data = {}; },
};
globalThis.document = {
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
    removeEventListener: () => {},
    createElement: () => ({ style: {}, setAttribute: () => {}, getContext: () => null }),
};

const { STATE } = await import("../src/ui/js/state.js");
const { TIMELINE_STATE, TIMELINE_HISTORY, SEQUENCE_MANAGER } = await import("../src/ui/js/timelineState.js");
const {
    amostrar,
    normalizar,
    ganhoParaDb,
    dbParaGanho,
} = await import("../src/ui/js/automacaoFaixa.js");
const {
    ganhoParaY,
    yParaGanho,
    faixaGeometriaVertical,
    desenharFaixaVolume,
    hitTestFaixaVolume,
    criarControladorFaixaTimeline,
    resumoFontesDucking,
    duckingEstaDesatualizado,
} = await import("../src/ui/js/timelineFaixa.js");

function quaseIgual(a, b, tol = 1e-6, msg = "") {
    const diff = Math.abs(a - b);
    assert.ok(diff <= tol, `${msg} (obtido=${a}, esperado=${b}, |Δ|=${diff})`);
}

console.log("--- Autoteste Timeline Automacao de Audio ---");

// 1. Mapeamento dB <-> Y (0 dB a ~80% da altura util, -60..0 dB, clamp [0, 1], passo 0.5 dB)
{
    const clipY = 100;
    const clipHeight = 60;
    const geom = faixaGeometriaVertical(clipY, clipHeight);
    const y0 = ganhoParaY(1.0, clipY, clipHeight);
    const fracAltura = (geom.yBase - y0) / geom.alturaUtil;
    quaseIgual(fracAltura, 0.80, 1e-6, "0 dB deve estar a 80% da altura util");

    for (const db of [-6, -12, -24, -45]) {
        const g = dbParaGanho(db);
        const y = ganhoParaY(g, clipY, clipHeight);
        const gVolta = yParaGanho(y, clipY, clipHeight);
        quaseIgual(gVolta, g, 1e-6, `Round-trip ${db} dB`);
    }

    assert.strictEqual(yParaGanho(clipY - 30, clipY, clipHeight), 1.0, "Clamp superior em 1.0");
    assert.strictEqual(yParaGanho(clipY + clipHeight + 20, clipY, clipHeight), 0.0, "Clamp inferior em 0.0");

    const gQuant = yParaGanho(y0 + 13.7, clipY, clipHeight, { passoDb: 0.5 });
    const dbQuant = ganhoParaDb(gQuant);
    quaseIgual(dbQuant, Math.round(dbQuant * 2) / 2, 1e-6, "Quantizacao de 0.5 dB no arraste");
    console.log("OK 1: Mapeamento dB <-> Y e quantizacao 0.5 dB validados");
}

// 2. Desenho no canvas (volume + volume_nivelador + sem volume)
{
    const ops = [];
    const fakeCtx = {
        save() { ops.push("save"); },
        restore() { ops.push("restore"); },
        beginPath() { ops.push("beginPath"); },
        rect() {},
        clip() {},
        setLineDash(d) { ops.push(["dash", d]); },
        moveTo(x, y) { ops.push(["moveTo", x, y]); },
        lineTo(x, y) { ops.push(["lineTo", x, y]); },
        arc(x, y, r) { ops.push(["arc", x, y, r]); },
        stroke() { ops.push("stroke"); },
        fill() { ops.push("fill"); },
        fillRect() {},
        strokeRect() {},
        fillText(t) { ops.push(["fillText", t]); },
        measureText(t) { return { width: t.length * 6 }; },
    };
    const cut = {
        id: "draw_1",
        inFrame: 0,
        outFrame: 240,
        keyframes: {
            volume: [
                { time_offset_s: 0, value: 1.0, easing: "linear" },
                { time_offset_s: 5, value: 0.25, easing: "linear" },
            ],
            volume_nivelador: [
                { time_offset_s: 0, value: 0.9, easing: "linear" },
                { time_offset_s: 5, value: 0.7, easing: "linear" },
            ],
        },
    };
    desenharFaixaVolume(fakeCtx, cut, 10, 50, 200, 60, 24, { hoveredClipId: "draw_1", hoveredPointIndex: 1 });
    assert.ok(ops.some(o => Array.isArray(o) && o[0] === "dash" && o[1].length === 2), "Nivelador desenha curva tracejada");
    assert.ok(ops.some(o => Array.isArray(o) && o[0] === "arc"), "Desenha nos da faixa de volume");
    assert.ok(ops.some(o => Array.isArray(o) && o[0] === "fillText" && o[1].includes("-12.0 dB")), "Exibe rotulo dB no no hovered");
    assert.strictEqual(cut.keyframes.volume.length, 2, "Desenho nao sobrescreve keyframes.volume");

    // Sem keyframes.volume nao lanca excecao
    desenharFaixaVolume(fakeCtx, { id: "vazio", inFrame: 0, outFrame: 120 }, 10, 50, 200, 60, 24, { hoveredClipId: "vazio" });
    console.log("OK 2: desenharFaixaVolume validado");
}

// 3. Hit-test, Ctrl+Clique, Drag c/ snap e Alt, Duplo Clique, Delete e Undo
{
    SEQUENCE_MANAGER.resetToSingleSequence();
    TIMELINE_STATE.fps = 24;
    TIMELINE_STATE.zoom = 1.0;
    TIMELINE_STATE.snappingEnabled = true;

    const clipAudio = {
        id: "a1",
        track: "A1",
        video_id: "1",
        inFrame: 0,
        outFrame: 240, // 10s
        timelineStartFrame: 0,
        timeline_start: 0,
        in: 0,
        out: 10,
        effects: [],
        keyframes: {},
    };
    STATE.activeTimelineCuts = [clipAudio];

    const geom = { startX: 0, clipY: 100, width: 240, clipHeight: 60 };
    let updateCount = 0;
    let lastSnap = null;
    const ctrl = criarControladorFaixaTimeline({
        getCuts: () => STATE.activeTimelineCuts,
        getFps: () => TIMELINE_STATE.fps,
        isTrackLocked: (tid) => TIMELINE_STATE.isTrackLocked(tid),
        trackKindOf: (tid) => TIMELINE_STATE.trackKindOf(tid),
        getActiveTool: () => "select",
        getSelectedClipId: () => clipAudio.id,
        getClipGeom: () => geom,
        isSnapEnabled: () => true,
        snapFrame: (f) => (Math.abs(f - 120) <= 8 ? 120 : f),
        setActiveSnapFrame: (f) => { lastSnap = f; },
        history: TIMELINE_HISTORY,
        onUpdate: () => { updateCount++; },
    });

    // Clique simples sem pontos nao intercepta (deixa arrastar clipe normalmente)
    assert.strictEqual(ctrl.onMouseDown({ button: 0, ctrlKey: false }, { clip: clipAudio, x: 60, y: 130 }), false);

    // Ctrl+Clique cria primeiro ponto e inicia drag
    const yMenos12 = ganhoParaY(dbParaGanho(-12), geom.clipY, geom.clipHeight);
    const resDown = ctrl.onMouseDown({ button: 0, ctrlKey: true }, { clip: clipAudio, x: 48, y: yMenos12 });
    assert.ok(resDown && resDown.handled && resDown.dragState === "audio-vol-kf", "Ctrl+Clique inicia drag audio-vol-kf");
    assert.strictEqual(clipAudio.keyframes.volume.length, 1, "Ponto inserido em keyframes.volume");

    // Arraste perto do frame 120 com snap ligado -> encaixa em 120 (5.0s)
    const yMenos6 = ganhoParaY(dbParaGanho(-6), geom.clipY, geom.clipHeight);
    ctrl.onMouseMove({ altKey: false }, { x: 123, y: yMenos6 });
    quaseIgual(clipAudio.keyframes.volume[0].time_offset_s, 5.0, 1e-6, "Snap encaixou tempo do ponto em 5.0s");
    assert.strictEqual(lastSnap, 120, "Guia de snap ativada no frame 120");

    // Arraste com Alt desliga snap
    ctrl.onMouseMove({ altKey: true }, { x: 123, y: yMenos6 });
    quaseIgual(clipAudio.keyframes.volume[0].time_offset_s, 123 / 24, 1e-4, "Alt desliga snap no arraste");
    assert.strictEqual(lastSnap, null, "Guia de snap limpa com Alt");

    ctrl.onMouseUp();
    assert.strictEqual(lastSnap, null, "Guia limpa no mouseup");
    assert.ok(updateCount >= 3, "onUpdate acionado durante down/move/up");

    // Undo desfaz toda a operacao de criacao+arraste em 1 passo
    TIMELINE_HISTORY.undo();
    const aposUndo = STATE.activeTimelineCuts.find(c => c.id === "a1");
    assert.ok(!aposUndo.keyframes.volume || aposUndo.keyframes.volume.length === 0, "1 Undo desfaz insercao+arraste");

    // Redo restaura o ponto
    TIMELINE_HISTORY.redo();
    const aposRedo = STATE.activeTimelineCuts.find(c => c.id === "a1");
    assert.strictEqual(aposRedo.keyframes.volume.length, 1, "Redo restaura ponto");

    // Hit-test no no (raio 7 px) e na linha (<= 5 px)
    aposRedo.keyframes.volume = normalizar([
        { time_offset_s: 0.0, value: 1.0, easing: "linear" },
        { time_offset_s: 10.0, value: 0.5, easing: "linear" },
    ]);
    const yZero = ganhoParaY(1.0, geom.clipY, geom.clipHeight);
    const hitNo = hitTestFaixaVolume(4, yZero + 5, aposRedo, geom, 24);
    assert.strictEqual(hitNo?.tipo, "ponto", "Hit-test detecta no dentro do raio de 7 px");
    assert.strictEqual(hitNo.index, 0);

    const yMeioLinha = ganhoParaY(0.75, geom.clipY, geom.clipHeight);
    const hitLinha = hitTestFaixaVolume(120, yMeioLinha + 4, aposRedo, geom, 24);
    assert.strictEqual(hitLinha?.tipo, "linha", "Hit-test detecta segmento da linha <= 5 px");

    // Clique na linha insere ponto e Delete remove com Undo
    const resLinha = ctrl.onMouseDown({ button: 0, ctrlKey: false }, { clip: aposRedo, x: 120, y: yMeioLinha });
    assert.ok(resLinha && resLinha.handled, "Clique na linha insere ponto");
    ctrl.onMouseUp();
    assert.strictEqual(aposRedo.keyframes.volume.length, 3, "Agora ha 3 pontos");

    assert.strictEqual(ctrl.onKeyDown({ key: "Delete" }), true, "Delete remove ponto selecionado");
    assert.strictEqual(aposRedo.keyframes.volume.length, 2, "Ponto selecionado removido por Delete");
    TIMELINE_HISTORY.undo();
    assert.strictEqual(STATE.activeTimelineCuts.find(c => c.id === "a1").keyframes.volume.length, 3, "Undo restaura ponto removido");

    // Duplo clique no no remove ponto
    const cutAt = STATE.activeTimelineCuts.find(c => c.id === "a1");
    const yP1 = ganhoParaY(cutAt.keyframes.volume[1].value, geom.clipY, geom.clipHeight);
    const xP1 = (cutAt.keyframes.volume[1].time_offset_s / 10) * geom.width;
    assert.strictEqual(ctrl.onDoubleClick({}, { clip: cutAt, x: xP1, y: yP1 }), true, "Duplo clique remove no");
    assert.strictEqual(cutAt.keyframes.volume.length, 2, "Ponto removido por duplo clique");
    assert.ok(!ctrl.onDoubleClick({}, { clip: cutAt, x: 120, y: 150 }), "Duplo clique fora da linha nao faz nada");

    // Pista travada bloqueia interacao
    TIMELINE_STATE.toggleTrackLock("A1", true);
    assert.strictEqual(ctrl.onMouseDown({ button: 0, ctrlKey: true }, { clip: cutAt, x: 50, y: 120 }), false, "Pista travada bloqueia Ctrl+Clique");
    TIMELINE_STATE.toggleTrackLock("A1", false);
    console.log("OK 3: Hit-test, Ctrl+Clique, Drag c/ Snap/Alt, Duplo Clique, Delete e Undo validados");
}

// 4. Trim esquerdo deslocando curva sem acumular e preservando dominio em tempo de timeline
{
    SEQUENCE_MANAGER.resetToSingleSequence();
    TIMELINE_STATE.fps = 24;
    const cut = {
        id: "trim_a1",
        track: "A1",
        video_id: "1",
        inFrame: 0,
        outFrame: 240, // 10s
        timelineStartFrame: 48, // inicia em 2s
        timeline_start: 2.0,
        in: 0,
        out: 10,
        effects: [],
        keyframes: {
            volume: [
                { time_offset_s: 0.0, value: 1.0, easing: "linear" },
                { time_offset_s: 4.0, value: 0.2, easing: "linear" },
                { time_offset_s: 8.0, value: 0.8, easing: "linear" },
            ],
            volume_nivelador: [
                { time_offset_s: 0.0, value: 0.9, easing: "linear" },
                { time_offset_s: 4.0, value: 0.5, easing: "linear" },
            ],
        },
    };
    STATE.activeTimelineCuts = [cut];

    // Mover na timeline nao muda curva
    const cutMoved = STATE.activeTimelineCuts[0];
    cutMoved.timelineStartFrame = 96;
    cutMoved.timeline_start = 96 / 24;
    quaseIgual(amostrar(cutMoved.keyframes.volume, 0.0), 1.0, 1e-9, "Mover clipe nao altera faixa");

    // Trim esquerdo de +48 frames (2.0s) via rippleTrimToPlayhead("head")
    TIMELINE_STATE.setPlayheadFrame(96 + 48); // +2.0s dentro do clipe
    const ok = TIMELINE_STATE.rippleTrimToPlayhead("head");
    assert.strictEqual(ok, true, "rippleTrimToPlayhead head executado");
    const aposTrim = STATE.activeTimelineCuts.find(c => c.id === "trim_a1");
    quaseIgual(amostrar(aposTrim.keyframes.volume, 0.0), 0.6, 1e-9, "Trim esquerdo interpola t=0 da fronteira (volume)");
    quaseIgual(amostrar(aposTrim.keyframes.volume, 2.0), 0.2, 1e-9, "Ponto 4s virou 2s apos trim de 2s");
    quaseIgual(amostrar(aposTrim.keyframes.volume, 6.0), 0.8, 1e-9, "Ponto 8s virou 6s apos trim de 2s");
    quaseIgual(amostrar(aposTrim.keyframes.volume_nivelador, 0.0), 0.7, 1e-9, "Trim esquerdo tambem desloca volume_nivelador");

    // Clipe com velocidade 2x: trim de 24 frames de TIMELINE (1.0s) desloca -1.0s na faixa (dominio de timeline)
    const cut2x = {
        id: "trim_2x",
        track: "A1",
        video_id: "1",
        speed: 2.0,
        inFrame: 0,
        outFrame: 120,
        timelineStartFrame: 0,
        in: 0,
        out: 10,
        keyframes: {
            volume: [
                { time_offset_s: 0.0, value: 1.0, easing: "linear" },
                { time_offset_s: 2.0, value: 0.2, easing: "linear" },
            ],
        },
    };
    TIMELINE_STATE.aplicarCabeca(cut2x, 0, 120, 24); // 1s de timeline
    quaseIgual(amostrar(cut2x.keyframes.volume, 0.0), 0.6, 1e-9, "Trim em clipe 2x desloca no dominio da timeline (-1s)");
    quaseIgual(amostrar(cut2x.keyframes.volume, 1.0), 0.2, 1e-9, "Ponto 2s virou 1s sem escalar por speed");
    console.log("OK 4: Trim esquerdo deslocando curvas sem duplo deslocamento e em dominio de timeline validado");
}

// 5. Split dividindo curva com ponto interpolado na fronteira SEM duplo deslocamento + Undo
{
    SEQUENCE_MANAGER.resetToSingleSequence();
    TIMELINE_STATE.fps = 24;
    const original = {
        id: "split_a1",
        track: "A1",
        video_id: "1",
        inFrame: 0,
        outFrame: 240, // 10s
        timelineStartFrame: 0,
        timeline_start: 0,
        in: 0,
        out: 10,
        effects: [],
        keyframes: {
            volume: [
                { time_offset_s: 0.0, value: 1.0, easing: "linear" },
                { time_offset_s: 6.0, value: 0.2, easing: "linear" },
                { time_offset_s: 10.0, value: 0.8, easing: "linear" },
            ],
            volume_nivelador: [
                { time_offset_s: 0.0, value: 0.8, easing: "linear" },
                { time_offset_s: 6.0, value: 0.4, easing: "linear" },
            ],
        },
        keyframes_meta: {
            volume: { origem: "ducking", fontes: ["v1"] },
        },
    };
    STATE.activeTimelineCuts = [original];

    const splitRes = TIMELINE_STATE.splitClipAtFrame("split_a1", 72, false); // tau = 3.0s
    assert.ok(splitRes && splitRes.leftClip && splitRes.rightClip, "splitClipAtFrame executado");

    const esq = splitRes.leftClip;
    const dir = splitRes.rightClip;
    // Em t=3.0s, valor esperado = 1.0 + (0.2 - 1.0) * (3/6) = 0.6
    quaseIgual(amostrar(esq.keyframes.volume, 3.0), 0.6, 1e-9, "Esquerda termina no ponto interpolado (0.6)");
    quaseIgual(amostrar(dir.keyframes.volume, 0.0), 0.6, 1e-9, "Direita comeca no ponto interpolado (0.6)");
    // Sem duplo deslocamento: o ponto de 6.0s deve ir para 3.0s (nao 0.0s!) e 10.0s para 7.0s
    quaseIgual(amostrar(dir.keyframes.volume, 3.0), 0.2, 1e-9, "Ponto 6s virou 3s (sem duplo deslocamento!)");
    quaseIgual(amostrar(dir.keyframes.volume, 7.0), 0.8, 1e-9, "Ponto 10s virou 7s");
    // Nivelador tambem dividido (t=3.0s => 0.6)
    quaseIgual(amostrar(esq.keyframes.volume_nivelador, 3.0), 0.6, 1e-9, "Nivelador esquerda na fronteira");
    quaseIgual(amostrar(dir.keyframes.volume_nivelador, 0.0), 0.6, 1e-9, "Nivelador direita na fronteira");
    quaseIgual(amostrar(dir.keyframes.volume_nivelador, 3.0), 0.4, 1e-9, "Nivelador direita em 3s");

    // Deep-clone de keyframes_meta
    dir.keyframes_meta.volume.fontes.push("v2");
    assert.deepStrictEqual(esq.keyframes_meta.volume.fontes, ["v1"], "Split faz deep-clone de keyframes_meta");

    // Undo restaura clipe unico original
    TIMELINE_HISTORY.undo();
    assert.strictEqual(STATE.activeTimelineCuts.length, 1, "Undo restaura 1 clipe");
    assert.strictEqual(STATE.activeTimelineCuts[0].keyframes.volume.length, 3, "Undo restaura 3 pontos originais");

    // Tambem validar splitAllTracksAtFrame
    const createdAll = TIMELINE_STATE.splitAllTracksAtFrame(72);
    assert.strictEqual(createdAll.length, 1, "splitAllTracksAtFrame dividiu clipe");
    quaseIgual(amostrar(createdAll[0].keyframes.volume, 0.0), 0.6, 1e-9, "splitAllTracksAtFrame direita comeca em 0.6");
    quaseIgual(amostrar(createdAll[0].keyframes.volume, 3.0), 0.2, 1e-9, "splitAllTracksAtFrame sem duplo deslocamento");
    console.log("OK 5: Split em fronteira interpolada sem duplo deslocamento validado");
}

// 6. Duplicacao preservando keyframes e keyframes_meta sem referencia compartilhada
{
    SEQUENCE_MANAGER.resetToSingleSequence();
    TIMELINE_STATE.fps = 24;
    const base = {
        id: "dup_src",
        track: "A1",
        video_id: "1",
        inFrame: 0,
        outFrame: 120,
        timelineStartFrame: 0,
        timeline_start: 0,
        in: 0,
        out: 5,
        effects: [{ type: "volume", level: 0.8 }],
        keyframes: {
            volume: [
                { time_offset_s: 0.0, value: 1.0, easing: "linear" },
                { time_offset_s: 2.0, value: 0.3, easing: "linear" },
            ],
            volume_nivelador: [{ time_offset_s: 0.0, value: 0.75, easing: "linear" }],
        },
        keyframes_meta: {
            volume: { origem: "ducking", fontes: ["v1"], params: { duck_db: -12 } },
            volume_nivelador: { origem: "nivelador", modo: "baixar" },
        },
    };
    STATE.activeTimelineCuts = [base];

    const dup = TIMELINE_STATE.duplicateClip("dup_src");
    assert.ok(dup && dup.id !== base.id, "duplicateClip criou novo clipe");
    assert.strictEqual(dup.timelineStartFrame, 120, "Duplicado colocado apos original");
    assert.deepStrictEqual(dup.keyframes, base.keyframes, "keyframes preservados na duplicacao");
    assert.deepStrictEqual(dup.keyframes_meta, base.keyframes_meta, "keyframes_meta preservado na duplicacao");

    dup.keyframes.volume[0].value = 0.05;
    dup.keyframes_meta.volume.fontes.push("v99");
    assert.strictEqual(base.keyframes.volume[0].value, 1.0, "Mutacao na copia nao afeta keyframes do original");
    assert.deepStrictEqual(base.keyframes_meta.volume.fontes, ["v1"], "Mutacao na copia nao afeta keyframes_meta do original");
    console.log("OK 6: Duplicacao preserva keyframes e keyframes_meta com deep-clone");
}

// 7. duckingEstaDesatualizado
{
    const voz1 = {
        id: "voz_1",
        track: "A1",
        video_id: "2",
        timelineStartFrame: 24,
        inFrame: 0,
        outFrame: 120,
        in: 0,
        out: 5,
        speed: 1.0,
        reverse: false,
        disabled: false,
    };
    const musica = {
        id: "mus_1",
        track: "A2",
        video_id: "3",
        timelineStartFrame: 0,
        inFrame: 0,
        outFrame: 240,
        keyframes: { volume: [{ time_offset_s: 0, value: 1.0, easing: "linear" }] },
        keyframes_meta: {
            volume: {
                origem: "ducking",
                fontes: ["voz_1"],
                fontes_snapshot: resumoFontesDucking([voz1], 24),
            },
        },
    };

    assert.strictEqual(duckingEstaDesatualizado(musica, [voz1, musica], 24), false, "Ducking atualizado inicialmente");

    // Mover voz -> desatualizado
    voz1.timelineStartFrame = 48;
    assert.strictEqual(duckingEstaDesatualizado(musica, [voz1, musica], 24), true, "Mover voz marca ducking desatualizado");

    // Restaurar e mudar velocidade -> desatualizado
    voz1.timelineStartFrame = 24;
    voz1.speed = 1.5;
    assert.strictEqual(duckingEstaDesatualizado(musica, [voz1, musica], 24), true, "Mudar velocidade da voz marca desatualizado");

    // Restaurar e mudar inFrame -> desatualizado
    voz1.speed = 1.0;
    voz1.inFrame = 12;
    assert.strictEqual(duckingEstaDesatualizado(musica, [voz1, musica], 24), true, "Trim inFrame da voz marca desatualizado");

    // Remover voz -> desatualizado
    assert.strictEqual(duckingEstaDesatualizado(musica, [musica], 24), true, "Remover voz marca desatualizado");
    console.log("OK 7: duckingEstaDesatualizado detecta mover/trim/velocidade/remocao");
}

// 8. Integracao timelineRenderer.drawWaveform (desenho da faixa mesmo mutado/carregando)
{
    const { CapiauTimelineRenderer } = await import("../src/ui/js/timelineRenderer.js");
    const ops = [];
    const fakeCtx = {
        save() {},
        restore() {},
        beginPath() {},
        rect() {},
        clip() {},
        setLineDash() {},
        moveTo() {},
        lineTo() {},
        arc(x, y, r) { ops.push(["arc", x, y, r]); },
        stroke() {},
        fill() {},
        fillRect() {},
        strokeRect() {},
        fillText() {},
        measureText(t) { return { width: t.length * 6 }; },
    };
    const fakeCanvas = {
        getContext: () => fakeCtx,
        width: 800,
        height: 300,
        clientWidth: 800,
        clientHeight: 300,
    };
    const renderer = new CapiauTimelineRenderer(fakeCanvas);
    renderer.ctx = fakeCtx;
    const cutMutado = {
        id: "r_mut",
        track: "A1",
        video_id: "1",
        inFrame: 0,
        outFrame: 120,
        keyframes: {
            volume: [
                { time_offset_s: 0.0, value: 1.0, easing: "linear" },
                { time_offset_s: 5.0, value: 0.25, easing: "linear" },
            ],
        },
    };
    renderer.drawWaveform(cutMutado, 0, 100, 200, 60, null, { id: "A1", kind: "audio", muted: true, volume: 0 });
    assert.strictEqual(ops.filter(o => o[0] === "arc").length, 2, "drawWaveform desenha faixa de volume mesmo quando pista mutada");
    console.log("OK 8: timelineRenderer.drawWaveform desenha faixa mesmo mutado");
}

// 9. Integracao timelineInteraction (trimClipLeft sem acumular + inspetor diamante/ducking/badge/nivelador/limpar)
{
    const { CapiauTimelineInteraction } = await import("../src/ui/js/timelineInteraction.js");
    SEQUENCE_MANAGER.resetToSingleSequence();
    TIMELINE_STATE.fps = 24;

    const fakeCanvas = {
        style: {},
        width: 800,
        height: 300,
        ownerDocument: globalThis.document,
        addEventListener() {},
        removeEventListener() {},
        getAttribute: () => null,
        setAttribute() {},
        removeAttribute() {},
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 300 }),
    };
    const fakeRenderer = {
        canvas: fakeCanvas,
        rulerHeight: 30,
        activeSnapFrame: null,
        requestRedraw() {},
        getLane: () => ({ top: 100, height: 60, track: { id: "A1", kind: "audio", locked: false } }),
    };
    const inter = new CapiauTimelineInteraction(fakeRenderer);

    const cutTrim = {
        id: "drag_trim_a1",
        track: "A1",
        video_id: "1",
        inFrame: 0,
        outFrame: 240,
        timelineStartFrame: 0,
        timeline_start: 0,
        in: 0,
        out: 10,
        effects: [],
        keyframes: {
            volume: [
                { time_offset_s: 0.0, value: 1.0, easing: "linear" },
                { time_offset_s: 4.0, value: 0.2, easing: "linear" },
            ],
        },
    };
    const cutVoz = {
        id: "voz_ref",
        track: "A2",
        video_id: "2",
        inFrame: 0,
        outFrame: 120,
        timelineStartFrame: 24,
        timeline_start: 1,
        in: 0,
        out: 5,
        speed: 1.0,
    };
    STATE.activeTimelineCuts = [cutTrim, cutVoz];

    // Simula arraste de trimClipLeft: +48 frames e depois volta para +24 frames (nao acumula!)
    inter.dragState = "trim-left";
    inter.dragStartClipFrame = 0;
    inter.dragStartInFrame = 0;
    inter.dragStartOutFrame = 240;
    inter.dragStartKeyframes = JSON.parse(JSON.stringify(cutTrim.keyframes));
    inter.trimClipLeft("drag_trim_a1", 48, false, false);
    quaseIgual(amostrar(STATE.activeTimelineCuts[0].keyframes.volume, 0.0), 0.6, 1e-9, "Arraste trim +48f -> t=0 vale 0.6");
    inter.trimClipLeft("drag_trim_a1", 24, false, false);
    quaseIgual(amostrar(STATE.activeTimelineCuts[0].keyframes.volume, 0.0), 0.8, 1e-9, "Retorno do arraste trim +24f -> t=0 vale 0.8 (sem acumulacao)");
    inter.dragState = null;
    inter.dragStartKeyframes = undefined;

    // Inspetor: renderAdjustmentsPanel gera diamante + botoes de automacao + nota LUFS
    let htmlCapturado = "";
    const btnMock = () => ({ onclick: null, disabled: false, addEventListener() {} });
    const botoes = {
        "#btn-vol-kf-diamond": btnMock(),
        "#btn-audio-ducking": btnMock(),
        "#btn-audio-nivelador": btnMock(),
        "#btn-audio-limpar-volume": btnMock(),
        "#btn-audio-limpar-nivelador": btnMock(),
    };
    const fakePanelContainer = {
        ownerDocument: globalThis.document,
        set innerHTML(v) { htmlCapturado = String(v); },
        get innerHTML() { return htmlCapturado; },
        querySelector(sel) { return botoes[sel] || null; },
        querySelectorAll() { return []; },
        addEventListener() {},
    };
    const origGetEl = globalThis.document.getElementById;
    globalThis.document.getElementById = (id) => (id === "adjustments-panel-content" ? fakePanelContainer : null);
    try {
        TIMELINE_STATE.playheadFrame = 48; // 1.0s dentro do clipe (timelineStartFrame=24)
        inter.renderAdjustmentsPanel(STATE.activeTimelineCuts[0]);
        assert.ok(htmlCapturado.includes("btn-vol-kf-diamond"), "Inspetor inclui botao diamante de volume");
        assert.ok(htmlCapturado.includes("btn-audio-ducking"), "Inspetor inclui botao Abaixar sob a voz");
        assert.ok(htmlCapturado.includes("btn-audio-nivelador"), "Inspetor inclui botao Nivelar falas");
        assert.ok(htmlCapturado.includes("RMS por frase — não é LUFS"), "Inspetor exibe nota RMS por frase");

        // Clique no diamante adiciona keyframe de volume no tempo relativo do playhead
        botoes["#btn-vol-kf-diamond"].onclick({ stopPropagation() {} });
        const kfVol = STATE.activeTimelineCuts.find(c => c.id === "drag_trim_a1").keyframes.volume;
        assert.ok(kfVol.some(p => Math.abs(p.time_offset_s - 1.0) <= 0.035), "Diamante inseriu keyframe em t=1.0s");

        // Ducking via fetch mockado (contrato exato de src/api/routes/audio_automacao.py)
        inter._fetchAudioAutoDuble = async (url, init) => {
            const body = JSON.parse(init.body);
            if (url === "/api/audio/ducking") {
                assert.ok(body.alvo && body.alvo.duracao_s > 0 && Array.isArray(body.vozes) && body.vozes.length === 1, "Payload ducking conforme DuckingRequest");
                return {
                    ok: true,
                    json: async () => ({
                        ok: true,
                        points: [
                            { time_offset_s: 0.0, value: 1.0, easing: "linear" },
                            { time_offset_s: 1.0, value: 0.25, easing: "linear" },
                        ],
                        keyframes_meta: { origem: "ducking", fontes: ["voz_ref"], params: { duck_db: -12 }, assinatura: "abc" },
                    }),
                };
            }
            if (url === "/api/audio/nivelador") {
                assert.ok(typeof body.video_id === "number" && body.modo === "baixar", "Payload nivelador conforme NiveladorRequest");
                return {
                    ok: true,
                    json: async () => ({
                        ok: true,
                        points: [
                            { time_offset_s: 0.0, value: 0.9, easing: "linear" },
                            { time_offset_s: 2.0, value: 0.65, easing: "linear" },
                        ],
                        keyframes_meta: { origem: "nivelador", params: { modo: "baixar" }, nao_e_lufs: true },
                    }),
                };
            }
            throw new Error("URL inesperada: " + url);
        };

        await botoes["#btn-audio-ducking"].onclick({ stopPropagation() {} });
        let musPosDuck = STATE.activeTimelineCuts.find(c => c.id === "drag_trim_a1");
        assert.strictEqual(musPosDuck.keyframes_meta?.volume?.origem, "ducking", "Ducking gravou keyframes_meta.volume");
        quaseIgual(amostrar(musPosDuck.keyframes.volume, 1.0), 0.25, 1e-6, "Ducking gravou curva de volume");
        assert.ok(!htmlCapturado.includes("badge-audio-ducking-desatualizado"), "Badge Desatualizado oculto enquanto voz intacta");

        // Mover clipe de voz -> renderAdjustmentsPanel mostra badge Desatualizado
        STATE.activeTimelineCuts.find(c => c.id === "voz_ref").timelineStartFrame = 72;
        inter.renderAdjustmentsPanel(STATE.activeTimelineCuts.find(c => c.id === "drag_trim_a1"));
        assert.ok(htmlCapturado.includes("badge-audio-ducking-desatualizado"), "Badge Desatualizado aparece apos mover voz");

        // Nivelador grava volume_nivelador separado de volume
        await botoes["#btn-audio-nivelador"].onclick({ stopPropagation() {} });
        let musPosNiv = STATE.activeTimelineCuts.find(c => c.id === "drag_trim_a1");
        assert.strictEqual(musPosNiv.keyframes_meta?.volume_nivelador?.origem, "nivelador", "Nivelador gravou keyframes_meta.volume_nivelador");
        quaseIgual(amostrar(musPosNiv.keyframes.volume_nivelador, 2.0), 0.65, 1e-6, "Nivelador gravou curva volume_nivelador");
        quaseIgual(amostrar(musPosNiv.keyframes.volume, 1.0), 0.25, 1e-6, "Nivelador nao sobrescreveu volume");

        // Limpar nivelador e limpar volume com Undo
        botoes["#btn-audio-limpar-nivelador"].onclick({ stopPropagation() {} });
        assert.ok(!STATE.activeTimelineCuts.find(c => c.id === "drag_trim_a1").keyframes.volume_nivelador, "Limpar removeu volume_nivelador");
        TIMELINE_HISTORY.undo();
        assert.ok(STATE.activeTimelineCuts.find(c => c.id === "drag_trim_a1").keyframes.volume_nivelador.length === 2, "Undo restaurou volume_nivelador");

        botoes["#btn-audio-limpar-volume"].onclick({ stopPropagation() {} });
        assert.ok(!STATE.activeTimelineCuts.find(c => c.id === "drag_trim_a1").keyframes.volume, "Limpar removeu volume");
    } finally {
        globalThis.document.getElementById = origGetEl;
    }
    console.log("OK 9: timelineInteraction (drag trim-left + inspetor diamante/ducking/badge/nivelador/limpar) validado");
}

console.log("\nTODOS OS AUTOTESTES DE TIMELINE AUTOMACAO DE AUDIO PASSARAM!");
