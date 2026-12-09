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
    desenharPilulaFaixaVolume,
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

// 10. Modificadores NLE (Ctrl hover/fino, Shift trava de eixo, Alt continuo) e fila de pilula na camada superior
{
    SEQUENCE_MANAGER.resetToSingleSequence();
    TIMELINE_STATE.fps = 24;
    TIMELINE_STATE.zoom = 1.0;

    const clipCheio = {
        id: "mod_cheio",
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
                { time_offset_s: 0.0, value: dbParaGanho(-12), easing: "linear" },
                { time_offset_s: 5.0, value: dbParaGanho(-12), easing: "linear" },
                { time_offset_s: 10.0, value: dbParaGanho(-12), easing: "linear" },
            ],
        },
    };
    const clipVazio = {
        id: "mod_vazio",
        track: "A2",
        video_id: "2",
        inFrame: 0,
        outFrame: 240,
        timelineStartFrame: 0,
        timeline_start: 0,
        in: 0,
        out: 10,
        effects: [],
        keyframes: {},
    };
    STATE.activeTimelineCuts = [clipCheio, clipVazio];

    const geom = { startX: 0, clipY: 100, width: 240, clipHeight: 80 };
    let lastSnap = null;
    const ctrl = criarControladorFaixaTimeline({
        getCuts: () => STATE.activeTimelineCuts,
        getFps: () => TIMELINE_STATE.fps,
        isTrackLocked: () => false,
        trackKindOf: () => "audio",
        getActiveTool: () => "select",
        getSelectedClipId: () => clipCheio.id,
        getClipGeom: () => geom,
        isSnapEnabled: () => true,
        snapFrame: (f) => (Math.abs(f - 120) <= 8 ? 120 : f),
        setActiveSnapFrame: (f) => { lastSnap = f; },
        history: TIMELINE_HISTORY,
        onUpdate: () => {},
    });

    // 10a. Hover com Ctrl sobre a linha amarela e sobre a guia 0 dB de clipe vazio ativa addPointMode
    const yLinha = ganhoParaY(dbParaGanho(-12), geom.clipY, geom.clipHeight);
    const hoverSemCtrl = ctrl.onMouseMove({ ctrlKey: false }, { clip: clipCheio, x: 60, y: yLinha });
    assert.strictEqual(hoverSemCtrl.addPointMode, false, "Sem Ctrl nao entra em addPointMode");
    assert.strictEqual(ctrl.estado.ctrlAddHoverClipId, null);

    const hoverComCtrl = ctrl.onMouseMove({ ctrlKey: true }, { clip: clipCheio, x: 60, y: yLinha });
    assert.strictEqual(hoverComCtrl.addPointMode, true, "Ctrl sobre linha amarela ativa addPointMode");
    assert.strictEqual(ctrl.estado.ctrlAddHoverClipId, "mod_cheio");

    const yGuiaZero = ganhoParaY(1.0, geom.clipY, geom.clipHeight);
    const hoverVazioCtrl = ctrl.onMouseMove({ ctrlKey: true }, { clip: clipVazio, x: 60, y: yGuiaZero });
    assert.strictEqual(hoverVazioCtrl.overGuideLine, true, "Detecta guia 0 dB em clipe vazio");
    assert.strictEqual(hoverVazioCtrl.addPointMode, true, "Ctrl sobre guia 0 dB ativa addPointMode");

    // 10b. Drag com Ctrl (Ajuste Fino: 0.20x vertical, passo 0.1 dB, sem salto)
    const xPt1 = 120; // t = 5.0s (indice 1)
    const downFino = ctrl.onMouseDown({ button: 0, ctrlKey: false }, { clip: clipCheio, x: xPt1, y: yLinha });
    assert.ok(downFino && downFino.dragState === "audio-vol-kf");
    const dbAntes = ganhoParaDb(clipCheio.keyframes.volume[downFino.pointIndex].value);

    // Move +20px para baixo com Ctrl (deve andar ~0.20 * 20px = 4px virtuais em Y e quantizar a 0.1 dB)
    const resFino = ctrl.onMouseMove({ ctrlKey: true }, { x: xPt1 + 20, y: yLinha + 20 });
    assert.strictEqual(resFino.modos.fine, true);
    const ptAposFino = clipCheio.keyframes.volume[resFino.pointIndex];
    const dbFino = ganhoParaDb(ptAposFino.value);
    quaseIgual(dbFino, Math.round(dbFino * 10) / 10, 1e-6, "Modo fino Ctrl quantiza a 0.1 dB");

    // Comparacao: mesmo delta Y sem Ctrl causaria variacao ~5x maior no ganho em dB
    const dbSemFino = ganhoParaDb(yParaGanho(yLinha + 20, geom.clipY, geom.clipHeight, { passoDb: 0.5 }));
    const deltaFino = Math.abs(dbAntes - dbFino);
    const deltaNormal = Math.abs(dbAntes - dbSemFino);
    assert.ok(deltaFino > 0 && deltaFino < deltaNormal * 0.4, `Ctrl fino reduz velocidade (${deltaFino.toFixed(2)} dB vs ${deltaNormal.toFixed(2)} dB)`);

    // Soltar Ctrl no meio do drag nao salta abruptamente
    ctrl.onMouseMove({ ctrlKey: false }, { x: xPt1 + 21, y: yLinha + 21 });
    const dbSemSalto = ganhoParaDb(clipCheio.keyframes.volume[ctrl.estado.dragging.pointIndex].value);
    assert.ok(Math.abs(dbSemSalto - dbFino) < 2.5, "Soltar Ctrl continua relativo ao ponto virtual sem salto");
    ctrl.onMouseUp();

    // 10c. Shift Trava de Eixo Vertical (So dB) e Horizontal (So Tempo)
    const ptIdx1 = clipCheio.keyframes.volume[1];
    const yPt1 = ganhoParaY(ptIdx1.value, geom.clipY, geom.clipHeight);
    const xPt1Cur = (ptIdx1.time_offset_s / 10) * geom.width;
    const tInicial = ptIdx1.time_offset_s;
    const vInicial = ptIdx1.value;

    ctrl.onMouseDown({ button: 0 }, { clip: clipCheio, x: xPt1Cur, y: yPt1 });
    // Movimento dominante vertical (dx=2, dy=15) com Shift -> trava tempo
    const resShiftY = ctrl.onMouseMove({ shiftKey: true }, { x: xPt1Cur + 2, y: yPt1 + 15 });
    assert.strictEqual(resShiftY.modos.lockedAxis, "y");
    quaseIgual(clipCheio.keyframes.volume[resShiftY.pointIndex].time_offset_s, tInicial, 1e-6, "Shift vertical trava time_offset_s");
    assert.ok(clipCheio.keyframes.volume[resShiftY.pointIndex].value < vInicial, "Shift vertical altera apenas o volume");
    ctrl.onMouseUp();

    const ptAgora = clipCheio.keyframes.volume[1];
    const xAgora = (ptAgora.time_offset_s / 10) * geom.width;
    const yAgora = ganhoParaY(ptAgora.value, geom.clipY, geom.clipHeight);
    const vAntesHoriz = ptAgora.value;
    ctrl.onMouseDown({ button: 0 }, { clip: clipCheio, x: xAgora, y: yAgora });
    // Movimento dominante horizontal (dx=25, dy=2) com Shift -> trava volume dB
    const resShiftX = ctrl.onMouseMove({ shiftKey: true, altKey: true }, { x: xAgora + 25, y: yAgora + 2 });
    assert.strictEqual(resShiftX.modos.lockedAxis, "x");
    quaseIgual(clipCheio.keyframes.volume[resShiftX.pointIndex].value, vAntesHoriz, 1e-6, "Shift horizontal trava dB");
    assert.ok(clipCheio.keyframes.volume[resShiftX.pointIndex].time_offset_s > ptAgora.time_offset_s, "Shift horizontal desliza apenas no tempo");
    ctrl.onMouseUp();

    // 10d. Alt Modo Livre (sem snap + dB continuo sem degrau de 0.5 dB)
    const xSnap = 123;
    const yNaoQuant = ganhoParaY(dbParaGanho(-12.23), geom.clipY, geom.clipHeight);
    ctrl.onMouseDown({ button: 0 }, { clip: clipCheio, x: (clipCheio.keyframes.volume[1].time_offset_s / 10) * geom.width, y: yAgora });
    const resAlt = ctrl.onMouseMove({ altKey: true }, { x: xSnap, y: yNaoQuant });
    assert.strictEqual(resAlt.modos.free, true);
    assert.strictEqual(lastSnap, null, "Alt desliga snap");
    const dbAlt = ganhoParaDb(clipCheio.keyframes.volume[resAlt.pointIndex].value);
    assert.ok(Math.abs(dbAlt - Math.round(dbAlt * 2) / 2) > 0.05, `Alt permite dB continuo fora da grade de 0.5 dB (${dbAlt.toFixed(3)} dB)`);
    ctrl.onMouseUp();

    // 10e. Fila de overlay diferido (overlayQueue) impede texto dentro do clipe e desenharPilulaFaixaVolume respeita viewport
    const opsFila = [];
    const textosInline = [];
    const ctxSpy = {
        save() {},
        restore() {},
        beginPath() {},
        rect() {},
        clip() {},
        roundRect(x, y, w, h) { opsFila.push(["roundRect", x, y, w, h]); },
        setLineDash() {},
        moveTo() {},
        lineTo() {},
        arc() {},
        stroke() {},
        fill() {},
        fillRect() {},
        strokeRect() {},
        fillText(t, x, y) { textosInline.push([t, x, y]); },
        measureText(t) { return { width: t.length * 6 }; },
    };
    const filaOverlays = [];
    desenharFaixaVolume(
        ctxSpy,
        { id: "ov_1", inFrame: 0, outFrame: 240, keyframes: { volume: [{ time_offset_s: 0, value: 0.25, easing: "linear" }, { time_offset_s: 5, value: 0.25, easing: "linear" }] } },
        10, 40, 200, 60, 24,
        { activeClipId: "ov_1", selectedPointIndex: 0, dragging: { clipId: "ov_1", pointIndex: 0, modos: { fine: true, lockedAxis: "y", free: false } } },
        filaOverlays
    );
    assert.strictEqual(textosInline.length, 0, "Com overlayQueue, texto dB nao e desenhado dentro do ctx.clip() do clipe");
    assert.strictEqual(filaOverlays.length, 1, "Pilula enfileirada em overlayQueue");
    assert.ok(filaOverlays[0].texto.includes("-12.0 dB") && filaOverlays[0].texto.includes("Fino") && filaOverlays[0].texto.includes("Só dB"));

    desenharPilulaFaixaVolume(ctxSpy, filaOverlays[0], { width: 800, height: 400, rulerHeight: 30 });
    assert.strictEqual(textosInline.length, 1, "Passagem final desenharPilulaFaixaVolume desenhou o texto");
    const ryBox = opsFila[0][2];
    assert.ok(ryBox >= 34, `Pilula respeita limite inferior da regua (ry=${ryBox} >= 34)`);
    console.log("OK 10: Modificadores NLE (Ctrl fino + hover add, Shift trava, Alt continuo) e overlayQueue validados");
}

// 11. _aplicarDuckingAudio filtra pistas mutadas/trilhas e extrai detalhe HTTP em caso de falha
{
    SEQUENCE_MANAGER.resetToSingleSequence();
    TIMELINE_STATE.fps = 24;
    TIMELINE_STATE.tracks = [
        { id: "A1", name: "Áudio Falas", kind: "audio", muted: false, locked: false },
        { id: "A2", name: "Trilha Ambiente (Curva)", kind: "audio", muted: false, locked: false },
        { id: "A3", name: "Trilha Demo", kind: "audio", muted: false, locked: false },
        { id: "A4", name: "Pulso Extra", kind: "audio", muted: true, locked: false },
    ];
    STATE.allVideos = [
        { id: 183, title: "Entrevista Bruno", category: "Entrevista", natureza: "video" },
        { id: 557, title: "Pad Suave", category: "Trilha", natureza: "audio" },
        { id: 558, title: "Outro Audio", category: "Entrevista", natureza: "video" },
    ];
    STATE.activeTimelineCuts = [
        { id: "v_fala", track: "A1", video_id: 183, name: "Fala 1", inFrame: 0, outFrame: 240, timelineStartFrame: 0 },
        { id: "m_pad", track: "A2", video_id: 557, name: "Trilha Ambiente", inFrame: 0, outFrame: 240, timelineStartFrame: 0 },
        { id: "m_alvo", track: "A3", video_id: 555, name: "Trilha Alvo", inFrame: 0, outFrame: 240, timelineStartFrame: 0 },
        { id: "m_mutada", track: "A4", video_id: 558, name: "Clipe Mutado", inFrame: 0, outFrame: 240, timelineStartFrame: 0 },
    ];

    const fakeCanvas = {
        style: {},
        width: 800,
        height: 300,
        addEventListener() {},
        removeEventListener() {},
        getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 300 }; },
    };
    const fakeRenderer = { canvas: fakeCanvas, requestRedraw() {} };
    const { CapiauTimelineInteraction } = await import("../src/ui/js/timelineInteraction.js");
    const inter = new CapiauTimelineInteraction(fakeRenderer);

    let vozesEnviadas = null;
    inter._fetchAudioAutoDuble = async (_url, init) => {
        const body = JSON.parse(init.body);
        vozesEnviadas = body.vozes.map(v => v.id);
        return {
            ok: true,
            json: async () => ({ ok: true, points: [{ time_offset_s: 0, value: 1 }, { time_offset_s: 1, value: 0.25 }], keyframes_meta: { origem: "ducking", fontes: ["v_fala"] } }),
        };
    };
    const okDuck = await inter._aplicarDuckingAudio("m_alvo", "m_alvo");
    assert.strictEqual(okDuck, true, "Ducking conclui quando ha voz valida");
    assert.deepStrictEqual(vozesEnviadas, ["v_fala"], "Ducking ignora pista de trilha (A2) e pista mutada (A4)");

    // Erro HTTP devolve detail legivel no logger e falha sem quebrar
    let loggedMsg = "";
    const origErr = console.error;
    console.error = (_tag, msg) => { loggedMsg = String(msg); };
    try {
        inter._fetchAudioAutoDuble = async () => ({
            ok: false,
            status: 404,
            json: async () => ({ detail: "Nenhum clipe de voz acessivel." }),
        });
        const failDuck = await inter._aplicarDuckingAudio("m_alvo", "m_alvo");
        assert.strictEqual(failDuck, false);
        assert.ok(loggedMsg.includes("Nenhum clipe de voz acessivel"), `Detalhe HTTP propagado (${loggedMsg})`);
    } finally {
        console.error = origErr;
    }
    console.log("OK 11: _aplicarDuckingAudio filtra trilhas/mutadas e propaga detail HTTP");
}

// 12. audioRole na pista (Voz / Música / SFX / Auto + Undo) e resolução multi-seleção para Auto-Ducking
{
    SEQUENCE_MANAGER.resetToSingleSequence();
    TIMELINE_STATE.fps = 24;
    TIMELINE_STATE.setTracks([
        { id: "V1", name: "Falas", kind: "video" },
        { id: "A1", name: "Locucao", kind: "audio" },
        { id: "A2", name: "Trilha Principal", kind: "audio", audioRole: "music" },
        { id: "A3", name: "Trilha Secundaria", kind: "audio" },
    ]);
    assert.strictEqual(TIMELINE_STATE.getTrack("A2").audioRole, "music", "setTracks preserva audioRole");

    // Cicla A1: null -> voice -> music -> sfx -> null, com Undo
    assert.strictEqual(TIMELINE_STATE.cycleTrackAudioRole("A1"), "voice");
    assert.deepStrictEqual(TIMELINE_STATE.getVoiceTrackIds(), ["A1"]);
    assert.strictEqual(TIMELINE_STATE.serializeTracks().find(t => t.id === "A1").audioRole, "voice");
    TIMELINE_HISTORY.undo();
    assert.strictEqual(TIMELINE_STATE.getTrack("A1").audioRole, null, "Undo restaura audioRole anterior");
    TIMELINE_HISTORY.redo();
    assert.strictEqual(TIMELINE_STATE.getTrack("A1").audioRole, "voice", "Redo restaura audioRole");

    // Papel explicito "voice" em A2 sobrescreve heuristica mesmo quando nome contem "Trilha"
    TIMELINE_STATE.setTrackAudioRole("A1", null);
    TIMELINE_STATE.setTrackAudioRole("A2", "voice");
    STATE.allVideos = [{ id: 557, title: "Trilha Falada", category: "Trilha", natureza: "audio" }];
    STATE.activeTimelineCuts = [
        { id: "v_a1", track: "A1", video_id: 183, name: "Clip A1", inFrame: 0, outFrame: 240, timelineStartFrame: 0 },
        { id: "m_a2", track: "A2", video_id: 557, name: "Trilha Falada", inFrame: 0, outFrame: 240, timelineStartFrame: 0 },
        { id: "m_a3", track: "A3", video_id: 555, name: "Musica Alvo", inFrame: 0, outFrame: 240, timelineStartFrame: 0 },
        { id: "v_vid", track: "V1", video_id: 183, link_id: "lnk_av_1", name: "Video Falado", inFrame: 0, outFrame: 240, timelineStartFrame: 0 },
    ];
    STATE.activeTimelineCuts[0].link_id = "lnk_av_1";

    const fakeCanvas = {
        style: {}, width: 800, height: 300,
        addEventListener() {}, removeEventListener() {},
        getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 300 }; },
    };
    const { CapiauTimelineInteraction } = await import("../src/ui/js/timelineInteraction.js");
    const inter = new CapiauTimelineInteraction({ canvas: fakeCanvas, requestRedraw() {} });

    const resExplicitVoice = inter._resolverClipesVozDucking(STATE.activeTimelineCuts[2]);
    assert.strictEqual(resExplicitVoice.origem, "pista_voz");
    assert.deepStrictEqual(resExplicitVoice.clips.map(c => c.id), ["m_a2"], "Pista marcada Voz tem prioridade sobre heuristica");

    // Multi-selecao: selecionar video vinculado V1 + audio A3 resolve corretamente alvo=A3, voz=A1
    TIMELINE_STATE.setTrackAudioRole("A2", "music");
    TIMELINE_STATE.setTrackAudioRole("A1", "voice");
    TIMELINE_STATE.selectedClipIds = new Set(["v_vid", "m_a3"]);
    const parSel = inter._resolverParDuckingDaSelecao(STATE.activeTimelineCuts[2]);
    assert.strictEqual(parSel.mode, "selection");
    assert.deepStrictEqual(parSel.targets.map(c => c.id), ["m_a3"]);
    assert.deepStrictEqual(parSel.voices.map(c => c.id), ["v_a1"]);

    console.log("OK 12: audioRole persistente e resolucao multi-selecao para Auto-Ducking validados");
}

console.log("\nTODOS OS AUTOTESTES DE TIMELINE AUTOMACAO DE AUDIO PASSARAM!");
