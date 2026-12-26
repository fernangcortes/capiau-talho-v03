// tests/autoteste_2c_viewport_multitrack_reverso.mjs
// Suíte Node ESM (node:assert/strict) — Estágio 2C (Viewport, Multi-Track, Reverso, Crop & Volume):
//   1. Defeito #8 — Composição Multi-Track (3 e 4 pistas simultâneas + cross_dissolve com pool >= 6)
//   2. Adjustment Layer entre pistas intermediárias (empilhamento N pistas, bypass e chamada legada)
//   3. Defeito #6 — Reverso alinhado ao Export (out - 1 frame, speeds 1x/2x/0.5x, hard_boundaries)
//   4. Fase 4 (computeContentRect) + Fase 5 (normalizeCropInset) + paridade mídia vs transform overlay
//   5. #adj-volume-slider (min="0" max="100") e setClipVolume (clamp em +15 dB)

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

// ── Polyfills de ambiente de navegador para execução em Node.js ESM ──
globalThis.window = globalThis;
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
};
globalThis.localStorage = {
    _data: {},
    getItem(k) { return this._data[k] ?? null; },
    setItem(k, v) { this._data[k] = String(v); },
    removeItem(k) { delete this._data[k]; },
    clear() { this._data = {}; }
};
globalThis.fetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve({}) });

const domRegistry = {};

function camelCaseProp(prop) {
    return String(prop).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
}

function makeStyle() {
    const style = {
        display: "",
        position: "",
        inset: "",
        pointerEvents: "",
        backdropFilter: "",
        webkitBackdropFilter: "",
        clipPath: "",
        opacity: "",
        zIndex: "",
        backgroundColor: "",
        mixBlendMode: "normal",
        width: "",
        height: "",
        left: "",
        top: "",
        right: "",
        bottom: "",
        transform: "",
        transformOrigin: "",
        filter: "",
        objectFit: "",
        margin: "",
        _cssText: "",
        get cssText() {
            return this._cssText;
        },
        set cssText(val) {
            this._cssText = String(val || "");
            this._cssText.split(";").forEach(decl => {
                const idx = decl.indexOf(":");
                if (idx <= 0) return;
                const k = decl.slice(0, idx).trim();
                const v = decl.slice(idx + 1).trim();
                this[k] = v;
                this[camelCaseProp(k)] = v;
            });
        },
        getPropertyValue(k) { return this[k] ?? this[camelCaseProp(k)] ?? null; },
        setProperty(k, v) {
            const val = String(v);
            this[k] = val;
            this[camelCaseProp(k)] = val;
        },
        removeProperty(k) {
            delete this[k];
            delete this[camelCaseProp(k)];
        }
    };
    return style;
}

function makeEl(id = "", tagName = "div") {
    const listeners = {};
    const el = {
        id: id || "",
        tagName: String(tagName || "div").toUpperCase(),
        style: makeStyle(),
        innerHTML: "",
        textContent: "",
        dataset: {},
        value: "",
        src: "",
        preload: "auto",
        muted: true,
        playsInline: true,
        paused: true,
        seeking: false,
        readyState: 4,
        currentTime: 0,
        playbackRate: 1.0,
        volume: 1.0,
        videoWidth: 0,
        videoHeight: 0,
        naturalWidth: 0,
        naturalHeight: 0,
        clientWidth: 0,
        clientHeight: 0,
        parentNode: null,
        parentElement: null,
        children: [],
        get nextSibling() {
            if (!el.parentNode || !Array.isArray(el.parentNode.children)) return null;
            const idx = el.parentNode.children.indexOf(el);
            return (idx >= 0 && idx + 1 < el.parentNode.children.length) ? el.parentNode.children[idx + 1] : null;
        },
        get ownerDocument() {
            return globalThis.document;
        },
        classList: {
            _classes: new Set(),
            add(c) { this._classes.add(c); },
            remove(c) { this._classes.delete(c); },
            contains(c) { return this._classes.has(c); },
            toggle(c, force) {
                if (force !== undefined) {
                    if (force) this._classes.add(c); else this._classes.delete(c);
                    return !!force;
                }
                if (this._classes.has(c)) {
                    this._classes.delete(c);
                    return false;
                }
                this._classes.add(c);
                return true;
            }
        },
        setAttribute(k, v) { el[k] = v; },
        getAttribute(k) {
            const val = el[k];
            return (val !== undefined && val !== "") ? val : null;
        },
        appendChild(child) {
            if (!child) return child;
            if (child.parentNode && Array.isArray(child.parentNode.children)) {
                const oldIdx = child.parentNode.children.indexOf(child);
                if (oldIdx >= 0) child.parentNode.children.splice(oldIdx, 1);
            }
            el.children.push(child);
            child.parentNode = el;
            child.parentElement = el;
            if (child.id) domRegistry[child.id] = child;
            return child;
        },
        insertBefore(newNode, refNode) {
            if (!newNode) return newNode;
            if (newNode.parentNode && Array.isArray(newNode.parentNode.children)) {
                const oldIdx = newNode.parentNode.children.indexOf(newNode);
                if (oldIdx >= 0) newNode.parentNode.children.splice(oldIdx, 1);
            }
            const idx = refNode ? el.children.indexOf(refNode) : -1;
            if (idx >= 0) el.children.splice(idx, 0, newNode);
            else el.children.push(newNode);
            newNode.parentNode = el;
            newNode.parentElement = el;
            if (newNode.id) domRegistry[newNode.id] = newNode;
            return newNode;
        },
        removeChild(child) {
            const idx = el.children.indexOf(child);
            if (idx >= 0) el.children.splice(idx, 1);
            if (child) {
                child.parentNode = null;
                child.parentElement = null;
            }
        },
        cloneNode() {
            const copy = makeEl("", el.tagName);
            copy.style.cssText = el.style.cssText;
            return copy;
        },
        play() {
            el.paused = false;
            return Promise.resolve();
        },
        pause() {
            el.paused = true;
        },
        load() {},
        getContext() { return null; },
        getBoundingClientRect() {
            return { left: 0, top: 0, width: el.clientWidth || 1920, height: el.clientHeight || 1080 };
        },
        addEventListener(ev, fn) {
            if (!listeners[ev]) listeners[ev] = [];
            listeners[ev].push(fn);
        },
        removeEventListener(ev, fn) {
            if (!listeners[ev]) return;
            listeners[ev] = listeners[ev].filter(f => f !== fn);
        },
        querySelector(sel) {
            if (sel.startsWith("#")) {
                const searchId = sel.slice(1);
                return domRegistry[searchId] || el.children.find(c => c.id === searchId) || null;
            }
            return null;
        },
        querySelectorAll() { return []; }
    };
    return el;
}

const bodyEl = makeEl("body", "body");

globalThis.document = {
    defaultView: globalThis,
    body: bodyEl,
    getElementById: (id) => domRegistry[id] || null,
    createElement: (tag) => makeEl("", tag),
    addEventListener: () => {},
    removeEventListener: () => {},
    querySelector: (sel) => {
        if (sel.startsWith("#")) return domRegistry[sel.slice(1)] || null;
        return null;
    },
    querySelectorAll: () => []
};

function registerEl(id, tag = "div", parent = null) {
    const el = makeEl(id, tag);
    domRegistry[id] = el;
    if (parent) parent.appendChild(el);
    return el;
}

function resetDomStage() {
    Object.keys(domRegistry).forEach(k => delete domRegistry[k]);
    bodyEl.children = [];

    const wrapper = registerEl("program-video-wrapper", "div", bodyEl);
    wrapper.clientWidth = 1952;
    wrapper.clientHeight = 1112;

    const viewport = registerEl("program-player-viewport", "div", wrapper);
    viewport.clientWidth = 1920;
    viewport.clientHeight = 1080;

    const mediaViewport = registerEl("program-media-viewport", "div", viewport);
    mediaViewport.clientWidth = 1920;
    mediaViewport.clientHeight = 1080;

    // 4 slots base de vídeo (a..d); extras (5, 6...) nascem sob demanda via _videoPool
    ["program-video-a", "program-video-b", "program-video-c", "program-video-d"].forEach(id => {
        const v = registerEl(id, "video", mediaViewport);
        v.style.cssText = "position:absolute; inset:0; width:100%; height:100%; max-width:none; max-height:none; display:none;";
    });

    // 2 slots base de foto
    ["program-player-photo", "program-player-photo-b"].forEach(id => {
        const img = registerEl(id, "img", mediaViewport);
        img.style.cssText = "display:none; position:absolute; inset:0; width:100%; height:100%; max-width:none; max-height:none;";
    });

    // Slot base de color matte
    const matte = registerEl("program-player-matte", "div", mediaViewport);
    matte.style.cssText = "display:none; position:absolute; inset:0; width:100%; height:100%; pointer-events:none;";

    // Camada de ajuste base
    const adj = registerEl("program-player-adjustment", "div", mediaViewport);
    adj.style.cssText = "display:none; position:absolute; inset:0; pointer-events:none;";

    // Overlay de Transform e Dip-to-White
    const transformOverlay = registerEl("program-transform-overlay", "div", mediaViewport);
    transformOverlay.style.display = "none";

    const dipWhite = registerEl("program-player-dip-white-overlay", "div", mediaViewport);
    dipWhite.style.display = "none";

    // HUD / Scrubber
    registerEl("program-current-time", "span", bodyEl);
    registerEl("timeline-current-time", "span", bodyEl);
    registerEl("program-duration-time", "span", bodyEl);
    registerEl("program-scrubber-progress-fill", "div", bodyEl);
    registerEl("program-scrubber-progress-handle", "div", bodyEl);
}

resetDomStage();

// Importações dos módulos do NLE
const { STATE } = await import("../src/ui/js/state.js");
const { TIMELINE_STATE } = await import("../src/ui/js/timelineState.js");
const { CapiauPlayer, computeContentRect, normalizeCropInset } = await import("../src/ui/js/player.js");
const { RENDER_CACHE_MANAGER } = await import("../src/ui/js/renderCache.js");
const { CapiauTimelineInteraction } = await import("../src/ui/js/timelineInteraction.js");

console.log("=== INICIANDO AUTOTESTE 2C: VIEWPORT, MULTI-TRACK, REVERSO, CROP & VOLUME ===\n");

const sharedPlayer = new CapiauPlayer();
sharedPlayer.textOverlayManager = { init() {}, sync() {}, render() {} };

function newPlayer() {
    resetDomStage();
    RENDER_CACHE_MANAGER.invalidateAll();
    sharedPlayer._layerShown = {};
    sharedPlayer._videoPoolSize = 4;
    sharedPlayer._photoPoolSize = 2;
    sharedPlayer._mattePoolSize = 2;
    sharedPlayer._adjustmentElsCriados = 1;
    sharedPlayer.audioPool = {};
    sharedPlayer.audioTransitionPool = {};
    return sharedPlayer;
}

function findActiveVideoEl(player, clipId) {
    return player._videoPool().find(e => e.dataset.activeClipId === String(clipId) && e.style.display === "block") || null;
}

function findActivePhotoEl(player, clipId) {
    return player._photoPool().find(e => e.dataset.activeClipId === String(clipId) && e.style.display === "block") || null;
}

function findActiveMatteEl(player, clipId) {
    return player._mattePool().find(e => e.dataset.activeClipId === String(clipId) && e.style.display === "block") || null;
}

// ─────────────────────────────────────────────────────────────────────────────
// CENÁRIO 1 — Defeito #8: Composição Multi-Track (3 e 4 pistas simultâneas)
// ─────────────────────────────────────────────────────────────────────────────
console.log("▶ Cenário 1: Composição Multi-Track (4 pistas simultâneas + cross_dissolve com pool >= 6)");

{
    // 1A: 4 pistas visíveis ativas no mesmo frame (V1 vídeo, V2 vídeo, V3 foto, V4 color matte)
    const player = newPlayer();
    TIMELINE_STATE.fps = 24;
    TIMELINE_STATE.width = 1920;
    TIMELINE_STATE.height = 1080;
    TIMELINE_STATE.muteHiddenTracksPlayback = true;
    TIMELINE_STATE.selectedClipId = null;
    TIMELINE_STATE.transitions = [];
    TIMELINE_STATE.tracks = [
        { id: "V4", name: "Matte", kind: "video", order: 0 },
        { id: "V3", name: "Foto", kind: "video", order: 1 },
        { id: "V2", name: "Overlay", kind: "video", order: 2 },
        { id: "V1", name: "Base", kind: "video", order: 3 },
        { id: "A1", name: "Audio", kind: "audio", order: 4 }
    ];

    STATE.allVideos = [
        { id: 101, name: "cam1.mp4", resolution: "1920x1080", proxy_path: "/proxy/101.mp4", duration: 10 },
        { id: 102, name: "cam2.mp4", resolution: "1920x1080", proxy_path: "/proxy/102.mp4", duration: 10 }
    ];
    STATE.allPhotos = [
        { id: 201, name: "still.png", resolution: "1080x1920", proxy_path: "/proxy/201.png" }
    ];

    const clipV1 = {
        id: "c_v1", type: "video", kind: "video", video_id: 101, track: "V1",
        in: 0, out: 4, inFrame: 0, outFrame: 96, timelineStartFrame: 0, effects: []
    };
    const clipV2 = {
        id: "c_v2", type: "video", kind: "video", video_id: 102, track: "V2",
        in: 0, out: 4, inFrame: 0, outFrame: 96, timelineStartFrame: 0, effects: []
    };
    const clipV3 = {
        id: "c_v3", type: "photo", kind: "photo", photo_id: 201, track: "V3",
        in: 0, out: 4, inFrame: 0, outFrame: 96, timelineStartFrame: 0, effects: [{ type: "fit", mode: "fit" }]
    };
    const clipV4 = {
        id: "c_v4", type: "video", kind: "color_matte", color: "#224488", track: "V4",
        in: 0, out: 4, inFrame: 0, outFrame: 96, timelineStartFrame: 0,
        effects: [{ type: "transform", opacity: 0.5, scale: 1, x: 0, y: 0, rotation: 0 }]
    };

    STATE.activeTimelineCuts = [clipV1, clipV2, clipV3, clipV4];
    TIMELINE_STATE.playheadFrame = 12;

    player.syncVideoToPlayhead();

    const elV1 = findActiveVideoEl(player, "c_v1");
    const elV2 = findActiveVideoEl(player, "c_v2");
    const elV3 = findActivePhotoEl(player, "c_v3");
    const elV4 = findActiveMatteEl(player, "c_v4");

    assert.ok(elV1 && elV1.style.display === "block", "V1 vídeo deve estar visível (block)");
    assert.ok(elV2 && elV2.style.display === "block", "V2 vídeo intermediário não pode ser descartado");
    assert.ok(elV3 && elV3.style.display === "block", "V3 foto intermediária não pode ser descartada");
    assert.ok(elV4 && elV4.style.display === "block", "V4 color matte deve estar visível (block)");

    const z1 = Number(elV1.style.zIndex);
    const z2 = Number(elV2.style.zIndex);
    const z3 = Number(elV3.style.zIndex);
    const z4 = Number(elV4.style.zIndex);
    assert.ok(z1 < z2 && z2 < z3 && z3 < z4, `Ordem estrita esperada zV1 < zV2 < zV3 < zV4 (obtido ${z1}, ${z2}, ${z3}, ${z4})`);
    console.log(`   ✔ Cenário 1A: 4 pistas simultâneas ativas com z-index estrito (${z1} < ${z2} < ${z3} < ${z4}).`);
}

{
    // 1B: 3 pistas de vídeo + transição video_cross_dissolve ativa em V1 (4 vídeos no ar + pool >= 6)
    const player = newPlayer();
    TIMELINE_STATE.fps = 24;
    TIMELINE_STATE.tracks = [
        { id: "V3", name: "Topo", kind: "video", order: 0 },
        { id: "V2", name: "Meio", kind: "video", order: 1 },
        { id: "V1", name: "Base", kind: "video", order: 2 }
    ];
    STATE.allVideos = [
        { id: 101, name: "a.mp4", resolution: "1920x1080", proxy_path: "/proxy/a.mp4", duration: 10 },
        { id: 102, name: "b.mp4", resolution: "1920x1080", proxy_path: "/proxy/b.mp4", duration: 10 },
        { id: 103, name: "v2.mp4", resolution: "1920x1080", proxy_path: "/proxy/v2.mp4", duration: 10 },
        { id: 104, name: "v3.mp4", resolution: "1920x1080", proxy_path: "/proxy/v3.mp4", duration: 10 },
        { id: 105, name: "next.mp4", resolution: "1920x1080", proxy_path: "/proxy/next.mp4", duration: 10 }
    ];
    STATE.allPhotos = [];

    const clipA = {
        id: "v1_a", type: "video", kind: "video", video_id: 101, track: "V1",
        in: 0, out: 2, inFrame: 0, outFrame: 48, timelineStartFrame: 0,
        effects: [{ type: "crossfade", side: "out", duration_s: 1, transitionId: "tr_1", transitionType: "video_cross_dissolve" }]
    };
    const clipB = {
        id: "v1_b", type: "video", kind: "video", video_id: 102, track: "V1",
        in: 0, out: 2, inFrame: 0, outFrame: 48, timelineStartFrame: 48,
        effects: [{ type: "crossfade", side: "in", duration_s: 1, transitionId: "tr_1", transitionType: "video_cross_dissolve" }]
    };
    const clipV2 = {
        id: "v2_mid", type: "video", kind: "video", video_id: 103, track: "V2",
        in: 0, out: 4, inFrame: 0, outFrame: 96, timelineStartFrame: 0, effects: []
    };
    const clipV3 = {
        id: "v3_top", type: "video", kind: "video", video_id: 104, track: "V3",
        in: 0, out: 4, inFrame: 0, outFrame: 96, timelineStartFrame: 0, effects: []
    };
    const clipUpcoming = {
        id: "v1_next", type: "video", kind: "video", video_id: 105, track: "V1",
        in: 0, out: 2, inFrame: 0, outFrame: 48, timelineStartFrame: 96, effects: []
    };

    STATE.activeTimelineCuts = [clipA, clipB, clipV2, clipV3, clipUpcoming];
    TIMELINE_STATE.transitions = [
        {
            id: "tr_1", type: "video_cross_dissolve", kind: "video",
            clipAId: "v1_a", clipBId: "v1_b", track: "V1",
            cutFrame: 48, durationFrames: 24, halfAFrames: 12, halfBFrames: 12, disabled: false
        }
    ];

    // Frame 42 está em [36, 60) -> progress = (42 - 36) / 24 = 0.25
    TIMELINE_STATE.playheadFrame = 42;
    player.syncVideoToPlayhead();

    const pool = player._videoPool();
    assert.ok(pool.length >= 6, `Pool deve expandir para >= 6 com 4 vídeos no ar (obtido ${pool.length})`);
    assert.ok(document.getElementById("program-video-a"), "Slot canônico program-video-a preservado");
    assert.ok(document.getElementById("program-video-d"), "Slot canônico program-video-d preservado");
    assert.ok(document.getElementById("program-video-extra-5"), "program-video-extra-5 criado no DOM");
    assert.ok(document.getElementById("program-video-extra-6"), "program-video-extra-6 criado no DOM");

    const elA = findActiveVideoEl(player, "v1_a");
    const elB = findActiveVideoEl(player, "v1_b");
    const elV2 = findActiveVideoEl(player, "v2_mid");
    const elV3 = findActiveVideoEl(player, "v3_top");
    assert.ok(elA && elB && elV2 && elV3, "Todos os 4 vídeos simultâneos devem estar no ar (display: block)");

    assert.equal(Number(elA.style.opacity), 1.0, "Cross dissolve: clipe A mantém opacidade 1.0 (zero dip-to-black espúrio)");
    assert.ok(Math.abs(Number(elB.style.opacity) - 0.25) < 1e-6, `Cross dissolve no frame 42: clipe B deve ter opacidade 0.25 (obtido ${elB.style.opacity})`);

    // Frame 48 -> progress = 0.50
    TIMELINE_STATE.playheadFrame = 48;
    player.syncVideoToPlayhead();
    const elA50 = findActiveVideoEl(player, "v1_a");
    const elB50 = findActiveVideoEl(player, "v1_b");
    assert.equal(Number(elA50.style.opacity), 1.0, "No ponto central da cross_dissolve clipe A continua em 1.0");
    assert.ok(Math.abs(Number(elB50.style.opacity) - 0.5) < 1e-6, `Cross dissolve no frame 48: clipe B deve ter opacidade 0.5 (obtido ${elB50.style.opacity})`);

    const zA = Number(elA50.style.zIndex);
    const zB = Number(elB50.style.zIndex);
    const z2 = Number(findActiveVideoEl(player, "v2_mid").style.zIndex);
    const z3 = Number(findActiveVideoEl(player, "v3_top").style.zIndex);
    assert.ok(zA < zB && zB < z2 && z2 < z3, `Ordem na transição + pistas superiores (${zA} < ${zB} < ${z2} < ${z3})`);
    console.log(`   ✔ Cenário 1B: 4 vídeos no ar, pool=${pool.length} (extra-5/6 criados), cross_dissolve sem dip-to-black.`);
}

// ─────────────────────────────────────────────────────────────────────────────
// CENÁRIO 2 — Adjustment Layer entre pistas intermediárias (N pistas)
// ─────────────────────────────────────────────────────────────────────────────
console.log("\n▶ Cenário 2: Adjustment Layer entre pistas intermediárias + bypass + chamada legada");

{
    const player = newPlayer();
    TIMELINE_STATE.fps = 24;
    TIMELINE_STATE.transitions = [];
    TIMELINE_STATE.tracks = [
        { id: "V4", name: "Topo", kind: "video", order: 0 },
        { id: "V3", name: "Ajuste", kind: "video", order: 1 },
        { id: "V2", name: "Meio", kind: "video", order: 2 },
        { id: "V1", name: "Base", kind: "video", order: 3 }
    ];
    STATE.allVideos = [
        { id: 101, name: "v1.mp4", resolution: "1920x1080", proxy_path: "/proxy/v1.mp4", duration: 10 },
        { id: 102, name: "v2.mp4", resolution: "1920x1080", proxy_path: "/proxy/v2.mp4", duration: 10 },
        { id: 104, name: "v4.mp4", resolution: "1920x1080", proxy_path: "/proxy/v4.mp4", duration: 10 }
    ];

    const cV1 = { id: "adj_c1", type: "video", kind: "video", video_id: 101, track: "V1", in: 0, out: 4, inFrame: 0, outFrame: 96, timelineStartFrame: 0, effects: [] };
    const cV2 = { id: "adj_c2", type: "video", kind: "video", video_id: 102, track: "V2", in: 0, out: 4, inFrame: 0, outFrame: 96, timelineStartFrame: 0, effects: [] };
    const adjV3 = {
        id: "adj_v3", type: "video", kind: "adjustment", track: "V3",
        in: 0, out: 4, inFrame: 0, outFrame: 96, timelineStartFrame: 0,
        blend_mode: "soft-light", blendMode: "soft-light", disabled: false,
        effects: [{ type: "color", brightness: -10, contrast: 15, saturation: 140, disabled: false }]
    };
    const cV4 = { id: "adj_c4", type: "video", kind: "video", video_id: 104, track: "V4", in: 0, out: 4, inFrame: 0, outFrame: 96, timelineStartFrame: 0, effects: [] };

    STATE.activeTimelineCuts = [cV1, cV2, adjV3, cV4];
    TIMELINE_STATE.playheadFrame = 24;

    player.syncVideoToPlayhead();

    const elV1 = findActiveVideoEl(player, "adj_c1");
    const elV2 = findActiveVideoEl(player, "adj_c2");
    const elV4 = findActiveVideoEl(player, "adj_c4");
    const adjEl = document.getElementById("program-player-adjustment");

    assert.equal(adjEl.style.display, "block", "Adjustment layer em V3 deve estar visível");
    assert.equal(adjEl.style.mixBlendMode, "soft-light", "Blend mode da adjustment layer deve ser soft-light");
    assert.ok(adjEl.style.backdropFilter.includes("saturate(1.40)"), "backdropFilter da adjustment layer deve conter saturate(1.40)");

    const z1 = Number(elV1.style.zIndex);
    const z2 = Number(elV2.style.zIndex);
    const zAdj = Number(adjEl.style.zIndex);
    const z4 = Number(elV4.style.zIndex);
    assert.ok(z1 < z2 && z2 < zAdj && zAdj < z4, `Ordem estrita esperada zV1 < zV2 < zAdjV3 < zV4 (obtido ${z1} < ${z2} < ${zAdj} < ${z4})`);

    // Bypass (disabled: true) oculta apenas o ajuste mantendo V1, V2 e V4 intactas
    adjV3.disabled = true;
    STATE.activeTimelineCuts = [cV1, cV2, adjV3, cV4];
    player.syncVideoToPlayhead();
    assert.equal(adjEl.style.display, "none", "Bypass da adjustment layer deve ocultar o elemento de ajuste");
    assert.equal(findActiveVideoEl(player, "adj_c1")?.style.display, "block", "V1 deve permanecer visível no bypass");
    assert.equal(findActiveVideoEl(player, "adj_c2")?.style.display, "block", "V2 deve permanecer visível no bypass");
    assert.equal(findActiveVideoEl(player, "adj_c4")?.style.display, "block", "V4 deve permanecer visível no bypass");

    // Chamada legada applyAdjustmentLayer(adjEl, cuts, frame, { base: "V1", overlay: "V3" }) preserva zIndex === "5"
    const adjV2Legacy = {
        id: "adj_v2_legacy", type: "video", kind: "adjustment", track: "V2",
        in: 0, out: 4, inFrame: 0, outFrame: 96, timelineStartFrame: 0,
        blend_mode: "soft-light", disabled: false,
        effects: [{ type: "color", contrast: 10, saturation: 120, disabled: false }]
    };
    player.applyAdjustmentLayer(adjEl, [adjV2Legacy], 24, { base: "V1", overlay: "V3" });
    assert.equal(adjEl.style.display, "block", "Chamada legada deve exibir a camada de ajuste");
    assert.equal(adjEl.style.zIndex, "5", "Chamada legada com { base: 'V1', overlay: 'V3' } deve preservar zIndex === '5'");
    console.log(`   ✔ Adjustment layer em V3 (${z1} < ${z2} < ${zAdj} < ${z4}), bypass OK, legado zIndex="5" OK.`);
}

// ─────────────────────────────────────────────────────────────────────────────
// CENÁRIO 3 — Defeito #6: Reverso alinhado ao Export (out - 1 frame)
// ─────────────────────────────────────────────────────────────────────────────
console.log("\n▶ Cenário 3: Defeito #6 — Reverso alinhado ao Export (out - 1 frame)");

{
    const player = newPlayer();
    const FPS = 24;
    TIMELINE_STATE.fps = FPS;
    const oldGetMaxMediaFrames = TIMELINE_STATE.getMaxMediaFrames;

    try {
        // Corte [10/24, 18/24): inFrame=10, outFrame=18, fps=24, reverse=true
        const revCut1x = {
            id: "rev_1x", type: "video", video_id: 101, track: "V1",
            inFrame: 10, outFrame: 18,
            in: 10 / FPS, out: 18 / FPS,
            timelineStartFrame: 0,
            reverse: true, speed: 1.0, hard_boundaries: true
        };

        const s0 = player._targetSecondsFor(revCut1x, 0);
        const s7 = player._targetSecondsFor(revCut1x, 7);
        assert.ok(Math.abs(s0 - 17 / 24) < 1e-9, `speed=1.0 frame 0 deve ser 17/24 (~0.708333), obtido ${s0}`);
        assert.ok(Math.abs(s7 - 10 / 24) < 1e-9, `speed=1.0 frame 7 deve ser 10/24 (~0.416667), obtido ${s7}`);
        assert.ok(s0 < 18 / 24, `Zero vazamento do quadro 18 (18/24 = 0.75): obtido ${s0}`);

        // Verifica todos os 8 frames [0..7] em 1x: nunca atinge 18/24 e decresce exatamente 1/24 por frame
        for (let f = 0; f < 8; f++) {
            const expected = (17 - f) / 24;
            const actual = player._targetSecondsFor(revCut1x, f);
            assert.ok(Math.abs(actual - expected) < 1e-9, `Frame ${f} em reverso 1x deve ser ${expected}, obtido ${actual}`);
        }

        // speed = 2.0 (avança 2 frames de mídia por frame da timeline)
        const revCut2x = {
            id: "rev_2x", type: "video", video_id: 101, track: "V1",
            inFrame: 10, outFrame: 14, // 4 frames na timeline * 2.0 = 8 frames de mídia [10/24, 18/24)
            in: 10 / FPS, out: 18 / FPS,
            timelineStartFrame: 0,
            reverse: true, speed: 2.0, hard_boundaries: true
        };
        assert.ok(Math.abs(player._targetSecondsFor(revCut2x, 0) - 17 / 24) < 1e-9, "speed=2.0 frame 0 -> 17/24");
        assert.ok(Math.abs(player._targetSecondsFor(revCut2x, 1) - 15 / 24) < 1e-9, "speed=2.0 frame 1 -> 15/24");
        assert.ok(Math.abs(player._targetSecondsFor(revCut2x, 2) - 13 / 24) < 1e-9, "speed=2.0 frame 2 -> 13/24");
        assert.ok(Math.abs(player._targetSecondsFor(revCut2x, 3) - 11 / 24) < 1e-9, "speed=2.0 frame 3 -> 11/24");

        // speed = 0.5 (avança 0.5 frame de mídia por frame da timeline)
        const revCutHalf = {
            id: "rev_05x", type: "video", video_id: 101, track: "V1",
            inFrame: 10, outFrame: 26, // 16 frames na timeline * 0.5 = 8 frames de mídia [10/24, 18/24)
            in: 10 / FPS, out: 18 / FPS,
            timelineStartFrame: 0,
            reverse: true, speed: 0.5, hard_boundaries: true
        };
        assert.ok(Math.abs(player._targetSecondsFor(revCutHalf, 0) - 17 / 24) < 1e-9, "speed=0.5 frame 0 -> 17/24");
        assert.ok(Math.abs(player._targetSecondsFor(revCutHalf, 1) - 17 / 24) < 1e-9, "speed=0.5 frame 1 -> 17/24: cada quadro do arquivo dura dois da timeline, como no export");
        assert.ok(Math.abs(player._targetSecondsFor(revCut1x, 3.7) - 14 / 24) < 1e-9, "agulha em fração de quadro (tocando): continua no quadro 14, não adianta para o 13");
        assert.ok(Math.abs(player._targetSecondsFor(revCutHalf, 2) - 16 / 24) < 1e-9, "speed=0.5 frame 2 -> 16/24");
        assert.ok(Math.abs(player._targetSecondsFor(revCutHalf, 14) - 10 / 24) < 1e-9, "speed=0.5 frame 14 -> 10/24");

        // hard_boundaries = true vs false
        TIMELINE_STATE.getMaxMediaFrames = () => 240; // arquivo de 10s (handles disponíveis)
        const clampBelow = player._targetSecondsFor(revCut1x, 12); // raw = (17 - 12)/24 = 5/24 < inSec (10/24)
        const clampAbove = player._targetSecondsFor(revCut1x, -2); // raw = 19/24 > outSec - 1/24 (17/24)
        assert.ok(Math.abs(clampBelow - 10 / 24) < 1e-9, "hard_boundaries=true deve clampar piso em inSec (10/24)");
        assert.ok(Math.abs(clampAbove - 17 / 24) < 1e-9, "hard_boundaries=true deve clampar teto em outSec - 1/fps (17/24)");

        // Plano invertido sem hard_boundaries: na fusão usa a imagem que sobra no arquivo, como o export
        // (depois do `out` para quem entra, antes do `in` para quem sai), e só congela onde o arquivo acaba.
        const revHandle = { ...revCut1x, hard_boundaries: false };
        const handlePastOut = player._targetSecondsFor(revHandle, -2);
        const handlePastIn = player._targetSecondsFor(revHandle, 12);
        assert.ok(Math.abs(handlePastOut - 19 / 24) < 1e-9, "invertido entrando na fusão usa a sobra depois do out (19/24)");
        assert.ok(Math.abs(handlePastIn - 5 / 24) < 1e-9, "invertido saindo da fusão usa a sobra antes do in (5/24)");
        assert.equal(player._targetSecondsFor(revHandle, 40), 0, "sem mais arquivo antes: congela no quadro 0");
        TIMELINE_STATE.getMaxMediaFrames = () => 20;
        assert.ok(Math.abs(player._targetSecondsFor(revHandle, -8) - 19 / 24) < 1e-9, "sem mais arquivo depois: congela no último quadro (19/24)");
        const revDentro = player._targetSecondsFor(revHandle, 3); // dentro do trecho: não muda
        assert.ok(Math.abs(revDentro - 14 / 24) < 1e-9, "dentro do trecho o invertido segue a agulha (14/24)");
        console.log("   ✔ Reverso validado em 1x, 2x, 0.5x e hard_boundaries true/false (zero vazamento de outFrame; invertido usa a sobra do arquivo como o export).");
    } finally {
        TIMELINE_STATE.getMaxMediaFrames = oldGetMaxMediaFrames;
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// CENÁRIO 4 — Fase 4 (computeContentRect) + Fase 5 (normalizeCropInset)
// ─────────────────────────────────────────────────────────────────────────────
console.log("\n▶ Cenário 4: computeContentRect, paridade applyMediaEffects/syncTransformOverlay & normalizeCropInset");

{
    // 4A: Matemática de computeContentRect
    const h16x9 = computeContentRect({ mediaAspect: 16 / 9, fitMode: "fit", rotation: 0, viewportWidth: 1920, viewportHeight: 1080 });
    assert.ok(Math.abs(h16x9.elWPct - 100) < 1e-6 && Math.abs(h16x9.elHPct - 100) < 1e-6, "16:9 em fit deve preencher 100% x 100%");
    assert.equal(Math.round(h16x9.w), 1920);
    assert.equal(Math.round(h16x9.h), 1080);

    const vFit = computeContentRect({ mediaAspect: 9 / 16, fitMode: "fit", rotation: 0, viewportWidth: 1920, viewportHeight: 1080 });
    assert.ok(Math.abs(vFit.elWPct - 31.640625) < 1e-4, `9:16 em fit deve ter elWPct=31.640625% (obtido ${vFit.elWPct})`);
    assert.ok(Math.abs(vFit.elHPct - 100) < 1e-6, "9:16 em fit deve ter elHPct=100%");
    assert.ok(vFit.x > 0, "9:16 em fit tem pillarbox (x > 0)");

    const vFill = computeContentRect({ mediaAspect: 9 / 16, fitMode: "fill", rotation: 0, viewportWidth: 1920, viewportHeight: 1080 });
    assert.equal(vFill.elWPct, 100, "9:16 em fill deve ter elWPct=100%");
    assert.equal(vFill.elHPct, 100, "9:16 em fill deve ter elHPct=100%");

    const vRot90 = computeContentRect({ mediaAspect: 9 / 16, fitMode: "fit", rotation: 90, viewportWidth: 1920, viewportHeight: 1080 });
    const vRot270 = computeContentRect({ mediaAspect: 9 / 16, fitMode: "fit", rotation: 270, viewportWidth: 1920, viewportHeight: 1080 });
    assert.equal(vRot90.sideways, true);
    assert.equal(vRot270.sideways, true);
    assert.ok(Math.abs(vRot90.elWPct - 56.25) < 1e-4 && Math.abs(vRot90.elHPct - (16 / 9) * 100) < 1e-3, "9:16 rotacionado 90° deve transpor caixa");
    assert.ok(Math.abs(vRot270.elWPct - vRot90.elWPct) < 1e-6 && Math.abs(vRot270.elHPct - vRot90.elHPct) < 1e-6, "90° e 270° devem ter dimensões idênticas");

    const hRot90 = computeContentRect({ mediaAspect: 16 / 9, fitMode: "fit", rotation: 90, viewportWidth: 1920, viewportHeight: 1080 });
    assert.ok(Math.abs(hRot90.elWPct - 56.25) < 1e-4 && Math.abs(hRot90.elHPct - 56.25) < 1e-4, "16:9 rotacionado 90° deve dar 56.25% x 56.25%");

    // 4B: Paridade exata entre applyMediaEffects e syncTransformOverlay para clipe vertical em fit
    const player = newPlayer();
    TIMELINE_STATE.fps = 24;
    TIMELINE_STATE.width = 1920;
    TIMELINE_STATE.height = 1080;
    TIMELINE_STATE.tracks = [{ id: "V1", name: "Base", kind: "video", order: 0 }];
    TIMELINE_STATE.transitions = [];
    STATE.allVideos = [
        { id: 501, name: "vertical.mp4", resolution: "1080x1920", proxy_path: "/proxy/vertical.mp4", duration: 10 }
    ];
    STATE.allPhotos = [];

    const verticalClip = {
        id: "clip_vert_fit", type: "video", kind: "video", video_id: 501, track: "V1",
        in: 0, out: 4, inFrame: 0, outFrame: 96, timelineStartFrame: 0,
        effects: [
            { type: "fit", mode: "fit" },
            { type: "transform", scale: 1.25, x: 12, y: -6, rotation: 0, opacity: 1.0, disabled: false },
            { type: "crop", top: 5, right: 10, bottom: 5, left: 10, disabled: false }
        ]
    };

    STATE.activeTimelineCuts = [verticalClip];
    TIMELINE_STATE.playheadFrame = 10;
    TIMELINE_STATE.selectedClipId = "clip_vert_fit";
    TIMELINE_STATE.autoTransformOverlay = true;

    player.syncVideoToPlayhead();

    const mediaEl = findActiveVideoEl(player, "clip_vert_fit");
    const overlayEl = document.getElementById("program-transform-overlay");

    assert.ok(mediaEl, "Clipe vertical deve estar ativo no player");
    assert.equal(overlayEl.style.display, "block", "Transform overlay deve estar visível");
    assert.equal(mediaEl.style.width, overlayEl.style.width, `Largura % deve ser idêntica (${mediaEl.style.width} === ${overlayEl.style.width})`);
    assert.equal(mediaEl.style.height, overlayEl.style.height, `Altura % deve ser idêntica (${mediaEl.style.height} === ${overlayEl.style.height})`);
    assert.equal(mediaEl.style.transform, overlayEl.style.transform, `Transform CSS deve ser idêntico (${mediaEl.style.transform})`);
    assert.equal(mediaEl.style.clipPath, overlayEl.style.clipPath, `Clip-path CSS deve ser idêntico (${mediaEl.style.clipPath})`);

    // 4C: normalizeCropInset (valores normais, desabilitados e extremos)
    assert.deepEqual(normalizeCropInset(null), { top: 0, right: 0, bottom: 0, left: 0 });
    assert.deepEqual(normalizeCropInset({ top: 20, right: 20, bottom: 20, left: 20, disabled: true }), { top: 0, right: 0, bottom: 0, left: 0 });
    assert.deepEqual(normalizeCropInset({ top: 10, right: 20, bottom: 15, left: 25 }), { top: 10, right: 20, bottom: 15, left: 25 });

    const extremeCrop = normalizeCropInset({ left: 60, right: 50, top: 70, bottom: 40 });
    assert.equal(extremeCrop.left, 60, "left=60 preservado");
    assert.equal(extremeCrop.right, 30, "right=50 deve ser clampado para 30 (left+right <= 90)");
    assert.ok(extremeCrop.left + extremeCrop.right <= 90, "Soma horizontal <= 90");
    assert.equal(extremeCrop.top, 70, "top=70 preservado");
    assert.equal(extremeCrop.bottom, 20, "bottom=40 deve ser clampado para 20 (top+bottom <= 90)");
    assert.ok(extremeCrop.top + extremeCrop.bottom <= 90, "Soma vertical <= 90");

    const overflowCrop = normalizeCropInset({ left: 120, right: 15, top: -10, bottom: 95 });
    assert.deepEqual(overflowCrop, { top: 0, right: 0, bottom: 90, left: 90 });

    console.log("   ✔ computeContentRect, paridade applyMediaEffects/syncTransformOverlay e normalizeCropInset validados.");
}

// ─────────────────────────────────────────────────────────────────────────────
// CENÁRIO 5 — #adj-volume-slider (max="100") e setClipVolume (clamp em +15 dB)
// ─────────────────────────────────────────────────────────────────────────────
console.log("\n▶ Cenário 5: #adj-volume-slider (min='0' max='100') e setClipVolume (clamp em +15 dB)");

{
    const interactionPath = path.resolve(process.cwd(), "src/ui/js/timelineInteraction.js");
    const interactionSrc = fs.readFileSync(interactionPath, "utf8");

    assert.ok(
        interactionSrc.includes('id="adj-volume-slider" type="range" min="0" max="100"'),
        "#adj-volume-slider deve ter min='0' max='100' em src/ui/js/timelineInteraction.js"
    );
    assert.ok(
        !interactionSrc.includes('id="adj-volume-slider" type="range" min="0" max="200"'),
        "#adj-volume-slider não deve mais ter max='200'"
    );

    // Exercita diretamente CapiauTimelineInteraction.setClipVolume() com valores > 1.0 e < 0
    const audioClip = {
        id: "aud_1", type: "audio", kind: "audio", video_id: 101, track: "A1",
        in: 0, out: 4, inFrame: 0, outFrame: 96, timelineStartFrame: 0, effects: []
    };
    TIMELINE_STATE.tracks = [{ id: "A1", name: "Audio", kind: "audio", order: 0 }];
    STATE.activeTimelineCuts = [audioClip];
    TIMELINE_STATE.selectedClipId = "aud_1";

    const fakeInteraction = Object.create(CapiauTimelineInteraction.prototype);
    fakeInteraction.syncMediaCutsMode = false;
    fakeInteraction._playerAudioAoVivo = () => null;
    fakeInteraction.showClipInspector = () => {};

    fakeInteraction.setClipVolume("aud_1", 1.75);
    const volHigh = STATE.activeTimelineCuts.find(c => c.id === "aud_1").effects.find(e => e.type === "volume");
    assert.ok(volHigh, "Efeito volume deve existir após setClipVolume(1.75)");
    assert.equal(volHigh.level, 1.75, "setClipVolume(1.75) deve preservar o reforço");
    fakeInteraction.setClipVolume("aud_1", 40);
    assert.equal(STATE.activeTimelineCuts[0].effects.find(e => e.type === "volume").level, 5.6234, "teto de +15 dB");

    fakeInteraction.setClipVolume("aud_1", -0.4);
    const volLow = STATE.activeTimelineCuts.find(c => c.id === "aud_1").effects.find(e => e.type === "volume");
    assert.equal(volLow.level, 0.0, "setClipVolume(-0.4) deve clampar para 0.0");

    fakeInteraction.setClipVolume("aud_1", 0.65);
    const volMid = STATE.activeTimelineCuts.find(c => c.id === "aud_1").effects.find(e => e.type === "volume");
    assert.equal(volMid.level, 0.65, "setClipVolume(0.65) deve preservar 0.65");

    console.log("   ✔ #adj-volume-slider [0..100] e setClipVolume clampeado em [0.0, +15 dB] validados.");
}

console.log("\n=== AUTOTESTE 2C CONCLUÍDO COM SUCESSO: TODOS OS 5 CENÁRIOS APROVADOS ===");
