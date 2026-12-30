// ============================================================================
// Autoteste 4F: Inserção de fala na agulha (Ripple / Overwrite) e no fim
// Execução: node tests/autoteste_fala_agulha.mjs
// ============================================================================
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// ── 0. Polyfills de Ambiente Node.js ESM ─────────────────────────────────────
globalThis.window = globalThis;
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };

const _storageData = {};
globalThis.localStorage = {
    getItem(k) { return Object.prototype.hasOwnProperty.call(_storageData, k) ? _storageData[k] : null; },
    setItem(k, v) { _storageData[k] = String(v); },
    removeItem(k) { delete _storageData[k]; },
    clear() { Object.keys(_storageData).forEach((k) => delete _storageData[k]); }
};

globalThis.document = {
    defaultView: globalThis,
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
    removeEventListener: () => {},
    createElement: (tag) => ({
        tagName: tag,
        style: {},
        classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
        appendChild() {},
        setAttribute() {},
        getAttribute: () => null,
        removeAttribute() {},
        addEventListener() {},
        removeEventListener() {},
        querySelector: () => null,
        querySelectorAll: () => []
    }),
    body: { appendChild() {}, querySelector: () => null }
};

const toasts = [];
globalThis.window.showToast = (msg, type = "info") => {
    toasts.push({ msg, type });
};

const ensureVisibleCalls = [];
globalThis.window.TIMELINE_INTERACTION = {
    ensureFrameVisible(frame) {
        ensureVisibleCalls.push(frame);
    }
};

const aqui = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(aqui, "..");
const jsDir = path.join(rootDir, "src", "ui", "js");

const { STATE } = await import(pathToFileURL(path.join(jsDir, "state.js")).href);
const {
    TIMELINE_STATE,
    TIMELINE_HISTORY,
    SPEECH_INSERT_MODES,
    SPEECH_INSERT_STORAGE_KEY,
    getSavedSpeechInsertMode,
    setSavedSpeechInsertMode
} = await import(pathToFileURL(path.join(jsDir, "timelineState.js")).href);
const { PanelsManager } = await import(pathToFileURL(path.join(jsDir, "panels.js")).href);

console.log("══════════════════════════════════════════════════════════════════════");
console.log("▶ AUTOTESTE 4F: INSERÇÃO DE FALA NA AGULHA (RIPPLE / OVERWRITE / FIM)");
console.log("══════════════════════════════════════════════════════════════════════");

const dur = (c) => c.outFrame - c.inFrame;
const fim = (c) => c.timelineStartFrame + dur(c);
const doTrack = (cuts, id) => cuts
    .filter((c) => c.track === id)
    .sort((a, b) => a.timelineStartFrame - b.timelineStartFrame);
const foto = (cuts) => JSON.stringify(
    [...cuts]
        .sort((a, b) => a.id.localeCompare(b.id))
        .map((c) => [c.id, c.track, c.timelineStartFrame, c.inFrame, c.outFrame, c.link_id])
);

function mk(id, track, start, duracao, extra = {}) {
    return {
        id,
        track,
        type: "video",
        video_id: 1,
        timelineStartFrame: start,
        timeline_start: start / 24,
        inFrame: 0,
        outFrame: duracao,
        in: 0,
        out: duracao / 24,
        link_id: null,
        ...extra
    };
}

function semSobreposicao(cuts) {
    const porPista = {};
    cuts.forEach((c) => (porPista[c.track] = porPista[c.track] || []).push(c));
    Object.entries(porPista).forEach(([pista, lista]) => {
        lista.sort((a, b) => a.timelineStartFrame - b.timelineStartFrame);
        for (let i = 1; i < lista.length; i++) {
            assert.ok(
                fim(lista[i - 1]) <= lista[i].timelineStartFrame,
                `Sobreposição detectada na pista ${pista}: ${fim(lista[i - 1])} > ${lista[i].timelineStartFrame}`
            );
        }
    });
}

function prepararCena({ syncV2 = true, lockV1 = false, lockA1 = false, lockV2 = false, playhead = 50 } = {}) {
    TIMELINE_STATE.fps = 24;
    STATE.allVideos = [{ id: 101, fps: 24, duration: 120, width: 1920, height: 1080 }];
    STATE.activeVideo = STATE.allVideos[0];
    TIMELINE_STATE.tracks.forEach((t) => {
        t.locked = false;
        t.syncLocked = true;
    });
    const track = (id) => TIMELINE_STATE.tracks.find((t) => t.id === id);
    track("V1").locked = lockV1;
    track("A1").locked = lockA1;
    track("V2").locked = lockV2;
    track("V2").syncLocked = syncV2;

    STATE.activeTimelineCuts = [
        mk("base_v1", "V1", 0, 100, { link_id: "L_BASE" }),
        mk("base_a1", "A1", 0, 100, { link_id: "L_BASE" }),
        mk("broll_v2", "V2", 30, 60),
        mk("title_t1", "T1", 120, 40, { kind: "title", text: "Legenda" }),
        mk("music_a2", "A2", 0, 160)
    ];
    TIMELINE_STATE.setPlayheadFrame(playhead);
    TIMELINE_HISTORY.clear();
    toasts.length = 0;
    ensureVisibleCalls.length = 0;
}

let falhas = 0;
function caso(nome, fn) {
    try {
        fn();
        console.log(`  ✔ ${nome}`);
    } catch (e) {
        falhas++;
        console.log(`  ✘ ${nome}\n      ${e.message}`);
    }
}

// ── 1. Retrocompatibilidade (sem mode e mode: "end") ─────────────────────────
caso("1. Retrocompatibilidade: insertSpeechCut sem mode anexa no fim da pista", () => {
    prepararCena({ playhead: 50 });
    const cut = TIMELINE_STATE.insertSpeechCut(101, 1, 3, {
        audioTrackId: "A1",
        speakerId: "spk_1"
    });
    assert.ok(cut, "Corte deve ser criado");
    assert.equal(cut.track, "V1");
    assert.equal(cut.timelineStartFrame, 100, "Sem mode deve anexar no fim (frame 100), não na agulha (50)");
    assert.equal(cut.inFrame, 24);
    assert.equal(cut.outFrame, 72);
    assert.equal(cut.is_speech_cut, true);
    assert.equal(cut.crossfadeFrames, 2);

    const cutEnd = TIMELINE_STATE.insertSpeechCut(101, 3, 5, {
        audioTrackId: "A1",
        mode: "end"
    });
    assert.ok(cutEnd);
    assert.equal(cutEnd.timelineStartFrame, 148, 'mode: "end" deve anexar após o fim atual (100 + 48 = 148)');
    semSobreposicao(STATE.activeTimelineCuts);
});

// ── 2. Modo Ripple com Sync Lock ON e OFF + Undo ─────────────────────────────
caso("2a. mode: 'ripple' com Sync Lock ON fatia V1/A1/V2, preserva link_id, avança playhead e Undo restaura tudo", () => {
    prepararCena({ syncV2: true, playhead: 50 });
    const antesCuts = foto(STATE.activeTimelineCuts);
    const antesPlayhead = TIMELINE_STATE.playheadFrame;

    const created = TIMELINE_STATE.insertSpeechCut(101, 1, 3, {
        mode: "ripple",
        speakerId: "spk_1",
        audioTrackId: "A1"
    });
    assert.ok(created, "Corte criado em ripple");
    assert.equal(created.track, "V1");
    assert.equal(created.timelineStartFrame, 50);
    assert.equal(created.inFrame, 24);
    assert.equal(created.outFrame, 72);
    assert.equal(created.is_speech_cut, true);
    assert.equal(created.crossfadeFrames, 2);
    assert.equal(created.speaker_id, "spk_1");
    assert.ok(created.link_id, "Par A/V inserido deve ter link_id");

    const cuts = STATE.activeTimelineCuts;
    semSobreposicao(cuts);

    // V1: [0..50] original, [50..98] fala nova (48f), [98..148] metade direita original
    const v1 = doTrack(cuts, "V1");
    assert.deepEqual(v1.map((c) => [c.timelineStartFrame, fim(c)]), [[0, 50], [50, 98], [98, 148]]);

    // A1: idem, com par vinculado na fala nova e na metade direita partida
    const a1 = doTrack(cuts, "A1");
    assert.deepEqual(a1.map((c) => [c.timelineStartFrame, fim(c)]), [[0, 50], [50, 98], [98, 148]]);
    assert.equal(v1[1].link_id, a1[1].link_id, "Fala inserida mantém link_id entre V1 e A1");
    assert.equal(a1[1].is_speech_cut, true);
    assert.equal(a1[1].speaker_id, "spk_1");
    assert.ok(v1[2].link_id && v1[2].link_id === a1[2].link_id, "Metades partidas à direita preservam link_id pareado");
    assert.notEqual(v1[2].link_id, "L_BASE", "Metade direita partida recebe link_id próprio distinto da esquerda");

    // V2 (Sync Lock ON): broll_v2 [30..90] é partido no frame 50 -> [30..50] e [98..138]
    const v2 = doTrack(cuts, "V2");
    assert.deepEqual(v2.map((c) => [c.timelineStartFrame, fim(c)]), [[30, 50], [98, 138]]);

    // T1 (Sync Lock ON): [120..160] empurrado +48 -> [168..208]
    assert.deepEqual(doTrack(cuts, "T1").map((c) => c.timelineStartFrame), [168]);

    // Agulha avança para startFrame + durFrames = 50 + 48 = 98
    assert.equal(TIMELINE_STATE.playheadFrame, 98);
    assert.equal(ensureVisibleCalls.at(-1), 98);

    // Undo restaura cortes exatos e playheadFrame
    assert.equal(TIMELINE_HISTORY.undo(), true);
    assert.equal(foto(STATE.activeTimelineCuts), antesCuts, "Undo deve restaurar todos os cortes");
    assert.equal(TIMELINE_STATE.playheadFrame, antesPlayhead, "Undo deve restaurar playheadFrame");
});

caso("2b. mode: 'ripple' com Sync Lock OFF em V2 mantém V2 parada", () => {
    prepararCena({ syncV2: false, playhead: 50 });
    const created = TIMELINE_STATE.insertSpeechCut(101, 1, 3, {
        mode: "ripple",
        audioTrackId: "A1"
    });
    assert.ok(created);
    const cuts = STATE.activeTimelineCuts;
    semSobreposicao(cuts);
    assert.deepEqual(
        doTrack(cuts, "V2").map((c) => [c.id, c.timelineStartFrame, fim(c)]),
        [["broll_v2", 30, 90]],
        "V2 com Sync Lock OFF não deve ser partida nem empurrada"
    );
    assert.deepEqual(doTrack(cuts, "V1").map((c) => [c.timelineStartFrame, fim(c)]), [[0, 50], [50, 98], [98, 148]]);
    assert.equal(TIMELINE_STATE.playheadFrame, 98);
});

// ── 3. Modo Overwrite + Undo ─────────────────────────────────────────────────
caso("3. mode: 'overwrite' sobrescreve só pistas alvo sem empurrar V2/T1/A2, avança playhead e Undo restaura", () => {
    prepararCena({ syncV2: true, playhead: 20 });
    const antesCuts = foto(STATE.activeTimelineCuts);
    const antesPlayhead = TIMELINE_STATE.playheadFrame;

    // 1s..3s @ 24fps = 48 frames -> sobrescreve [20..68] em V1 e A1
    const created = TIMELINE_STATE.insertSpeechCut(101, 1, 3, {
        mode: "overwrite",
        speakerId: "spk_over",
        audioTrackId: "A1"
    });
    assert.ok(created);
    assert.equal(created.timelineStartFrame, 20);
    assert.equal(created.is_speech_cut, true);
    assert.equal(created.speaker_id, "spk_over");

    const cuts = STATE.activeTimelineCuts;
    semSobreposicao(cuts);

    // V1 e A1: [0..20] original, [20..68] fala nova, [68..100] restante do clipe original (sem empurrar!)
    assert.deepEqual(doTrack(cuts, "V1").map((c) => [c.timelineStartFrame, fim(c)]), [[0, 20], [20, 68], [68, 100]]);
    assert.deepEqual(doTrack(cuts, "A1").map((c) => [c.timelineStartFrame, fim(c)]), [[0, 20], [20, 68], [68, 100]]);

    // Outras pistas 100% intactas
    assert.deepEqual(doTrack(cuts, "V2").map((c) => [c.id, c.timelineStartFrame, fim(c)]), [["broll_v2", 30, 90]]);
    assert.deepEqual(doTrack(cuts, "T1").map((c) => [c.id, c.timelineStartFrame, fim(c)]), [["title_t1", 120, 160]]);
    assert.deepEqual(doTrack(cuts, "A2").map((c) => [c.id, c.timelineStartFrame, fim(c)]), [["music_a2", 0, 160]]);

    // Agulha avança para 20 + 48 = 68
    assert.equal(TIMELINE_STATE.playheadFrame, 68);

    // Undo restaura cortes exatos e playheadFrame
    assert.equal(TIMELINE_HISTORY.undo(), true);
    assert.equal(foto(STATE.activeTimelineCuts), antesCuts);
    assert.equal(TIMELINE_STATE.playheadFrame, antesPlayhead);
});

// ── 4. Pistas Travadas (Track Lock) ──────────────────────────────────────────
caso("4a. V1 travada e A1 destravada: insere apenas áudio em A1 sem link_id", () => {
    prepararCena({ lockV1: true, lockA1: false, playhead: 50 });
    const created = TIMELINE_STATE.insertSpeechCut(101, 1, 2, {
        mode: "overwrite",
        speakerId: "spk_audio_only",
        audioTrackId: "A1"
    });
    assert.ok(created, "Deve retornar o clipe de áudio criado");
    assert.equal(created.track, "A1");
    assert.equal(created.link_id, null, "Sem link_id quando vídeo está travado");
    assert.equal(created.is_speech_cut, true);

    const cuts = STATE.activeTimelineCuts;
    assert.deepEqual(doTrack(cuts, "V1").map((c) => [c.id, c.timelineStartFrame, fim(c)]), [["base_v1", 0, 100]], "V1 travada não pode ser alterada");
    assert.deepEqual(doTrack(cuts, "A1").map((c) => [c.timelineStartFrame, fim(c)]), [[0, 50], [50, 74], [74, 100]]);
    assert.equal(TIMELINE_STATE.playheadFrame, 74);
});

caso("4b. V1 e A1 ambas travadas: retorna null, avisa com toast e não grava histórico", () => {
    prepararCena({ lockV1: true, lockA1: true, playhead: 50 });
    const antesCuts = foto(STATE.activeTimelineCuts);
    const created = TIMELINE_STATE.insertSpeechCut(101, 1, 3, {
        mode: "ripple",
        audioTrackId: "A1"
    });
    assert.equal(created, null, "Deve retornar null quando vídeo e áudio estão travados");
    assert.equal(foto(STATE.activeTimelineCuts), antesCuts, "Nenhum corte deve mudar");
    assert.equal(TIMELINE_STATE.playheadFrame, 50, "Agulha não deve se mover");
    assert.equal(TIMELINE_HISTORY.undoStack.length, 0, "Não deve gravar entrada no histórico");
    assert.ok(toasts.some((t) => t.type === "warning"), "Deve exibir toast de aviso");
});

// ── 5. Persistência, Helper de UI e Checagem Estrutural ──────────────────────
caso("5a. Persistência de SPEECH_INSERT_MODES / getSavedSpeechInsertMode / setSavedSpeechInsertMode", () => {
    assert.deepEqual(SPEECH_INSERT_MODES, ["ripple", "overwrite", "end"]);
    assert.equal(SPEECH_INSERT_STORAGE_KEY, "capiau.speechInsertMode");

    localStorage.clear();
    assert.equal(getSavedSpeechInsertMode(), "ripple", 'Padrão deve ser "ripple"');

    localStorage.setItem(SPEECH_INSERT_STORAGE_KEY, "valor_invalido");
    assert.equal(getSavedSpeechInsertMode(), "ripple", 'Valor inválido no storage cai para "ripple"');

    assert.equal(setSavedSpeechInsertMode("overwrite"), "overwrite");
    assert.equal(localStorage.getItem(SPEECH_INSERT_STORAGE_KEY), "overwrite");
    assert.equal(getSavedSpeechInsertMode(), "overwrite");

    assert.equal(setSavedSpeechInsertMode("end"), "end");
    assert.equal(localStorage.getItem(SPEECH_INSERT_STORAGE_KEY), "end");
    assert.equal(getSavedSpeechInsertMode(), "end");

    // Modo inválido não corrompe storage
    assert.equal(setSavedSpeechInsertMode("invalido"), "end");
    assert.equal(localStorage.getItem(SPEECH_INSERT_STORAGE_KEY), "end");

    // Segurança em ambiente sem localStorage (SSR / exceção)
    const origStorage = globalThis.localStorage;
    try {
        globalThis.localStorage = {
            getItem() { throw new Error("blocked"); },
            setItem() { throw new Error("blocked"); }
        };
        assert.equal(getSavedSpeechInsertMode(), "ripple");
        assert.equal(setSavedSpeechInsertMode("overwrite"), "overwrite");
    } finally {
        globalThis.localStorage = origStorage;
    }
});

caso("5b. Helper _executarInsercaoFala em PanelsManager executa os 3 modos, salva preferência e emite feedback", () => {
    localStorage.clear();
    prepararCena({ playhead: 40 });
    const fakePanel = Object.create(PanelsManager.prototype);
    fakePanel.transcriptContainer = null;

    const statusMsgs = [];
    const onStatus = (payload) => statusMsgs.push(payload?.text || "");
    STATE.on("statusChanged", onStatus);

    try {
        // Sem modo explícito usa salvo ("ripple")
        const c1 = fakePanel._executarInsercaoFala({
            videoId: 101, inSec: 1, outSec: 2, speakerId: "Ana", audioTrackId: "A1"
        });
        assert.ok(c1);
        assert.equal(c1.timelineStartFrame, 40);
        assert.ok(toasts.at(-1).msg.includes("Fala inserida na agulha (empurrando)"));

        // Modo explícito "overwrite" salva preferência e sobrescreve na agulha atual (64)
        const c2 = fakePanel._executarInsercaoFala({
            videoId: 101, inSec: 2, outSec: 3, speakerId: "Ana", audioTrackId: "A1", mode: "overwrite"
        });
        assert.ok(c2);
        assert.equal(getSavedSpeechInsertMode(), "overwrite");
        assert.equal(c2.timelineStartFrame, 64);
        assert.ok(toasts.at(-1).msg.includes("Fala sobrescrita na agulha"));

        // Modo explícito "end" salva preferência e anexa no fim
        const c3 = fakePanel._executarInsercaoFala({
            videoId: 101, inSec: 3, outSec: 4, speakerId: "Ana", audioTrackId: "A1", mode: "end"
        });
        assert.ok(c3);
        assert.equal(getSavedSpeechInsertMode(), "end");
        assert.equal(c3.timelineStartFrame, 124);
        assert.ok(toasts.at(-1).msg.includes("Fala anexada no fim da pista"));
        assert.equal(statusMsgs.length, 3);
    } finally {
        STATE.off("statusChanged", onStatus);
    }
});

caso("5c. Checagem estrutural de panels.js (HUD 3 botões, menu de contexto, clamp e tooltips) e styles.css", () => {
    const panelsSrc = fs.readFileSync(path.join(jsDir, "panels.js"), "utf8");
    const cssSrc = fs.readFileSync(path.join(rootDir, "src", "ui", "styles.css"), "utf8");

    // Imports e helper central
    assert.ok(panelsSrc.includes("SPEECH_INSERT_MODES"), "panels.js importa SPEECH_INSERT_MODES");
    assert.ok(panelsSrc.includes("getSavedSpeechInsertMode"), "panels.js importa getSavedSpeechInsertMode");
    assert.ok(panelsSrc.includes("setSavedSpeechInsertMode"), "panels.js importa setSavedSpeechInsertMode");
    assert.ok(panelsSrc.includes("_executarInsercaoFala("), "panels.js define _executarInsercaoFala");

    // 3 botões no HUD com data-mode e data-tooltip (sem title nativo)
    assert.ok(panelsSrc.includes('btn-insert-selection" data-mode="ripple"'), 'HUD possui .btn-insert-selection[data-mode="ripple"]');
    assert.ok(panelsSrc.includes('btn-insert-selection-overwrite" data-mode="overwrite"'), 'HUD possui .btn-insert-selection-overwrite[data-mode="overwrite"]');
    assert.ok(panelsSrc.includes('btn-insert-selection-end" data-mode="end"'), 'HUD possui .btn-insert-selection-end[data-mode="end"]');
    assert.ok(panelsSrc.includes('data-tooltip="Inserir na agulha (empurrar / Ripple com Sync Lock)"'), "Tooltip do botão ripple");
    assert.ok(panelsSrc.includes('data-tooltip="Inserir na agulha (sobrescrever / Overwrite)"'), "Tooltip do botão overwrite");
    assert.ok(panelsSrc.includes('data-tooltip="Anexar no fim da pista"'), "Tooltip do botão end");
    assert.ok(panelsSrc.includes("hud.offsetWidth || 360"), "Clamp horizontal usa hud.offsetWidth || 360");
    assert.ok(panelsSrc.includes("Botão direito para escolher modo"), "Tooltip dinâmico do botão da bolha instrui clique direito");
    assert.ok(!panelsSrc.includes('insertBtn.title ='), "insertBtn não usa title nativo");

    // Menu de contexto da fala com separador + 3 ações
    assert.ok(panelsSrc.includes('id="ctx-insert-ripple"'), "Menu possui #ctx-insert-ripple");
    assert.ok(panelsSrc.includes('id="ctx-insert-overwrite"'), "Menu possui #ctx-insert-overwrite");
    assert.ok(panelsSrc.includes('id="ctx-insert-end"'), "Menu possui #ctx-insert-end");
    assert.ok(panelsSrc.includes("Inserir na agulha (empurrar)"), "Rótulo de ripple no menu");
    assert.ok(panelsSrc.includes("Inserir na agulha (sobrescrever)"), "Rótulo de overwrite no menu");
    assert.ok(panelsSrc.includes("Inserir no fim"), "Rótulo de end no menu");

    // CSS dedicado 4F em styles.css
    assert.ok(cssSrc.includes("/* === 4F: Inserção de fala na agulha / fim === */"), "Bloco 4F presente em styles.css");
    assert.ok(cssSrc.includes(".transcript-selection-hud"), "Regra .transcript-selection-hud em styles.css");
    assert.ok(cssSrc.includes(".transcript-selection-hud .hud-insert-btn.active-default"), "Regra .active-default do HUD em styles.css");
    assert.ok(cssSrc.includes(".transcript-bubble .insert-timeline-btn"), "Regra .insert-timeline-btn em styles.css");
    assert.ok(cssSrc.includes(".custom-context-menu .menu-item.active-default"), "Regra .active-default do menu de contexto em styles.css");
});

if (falhas > 0) {
    console.log(`\n✘ ${falhas} falha(s) encontrada(s).`);
    process.exit(1);
}
console.log("\n✅ AUTOTESTE 4F: TODOS OS CASOS PASSARAM COM SUCESSO!");
