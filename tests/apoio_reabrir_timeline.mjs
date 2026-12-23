// Apoio de test_importacao_marcadores_titulos.py: abre a linha do banco e salva de novo, com o
// código do editor (o mesmo caminho de sequenceTabs.js). Uso: node apoio_reabrir_timeline.mjs linha.json
import { readFileSync } from "node:fs";

const nada = () => {};
const elemento = () => ({ style: {}, appendChild: nada, setAttribute: nada });
globalThis.window = globalThis;
globalThis.addEventListener = globalThis.removeEventListener = nada;
globalThis.requestAnimationFrame = cb => setTimeout(cb, 0);
globalThis.cancelAnimationFrame = id => clearTimeout(id);
globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
globalThis.localStorage = { getItem: () => null, setItem: nada, removeItem: nada, clear: nada };
globalThis.document = {
    defaultView: globalThis, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
    createElement: elemento, body: { appendChild: nada }, addEventListener: nada, removeEventListener: nada,
};

const linha = JSON.parse(readFileSync(process.argv[2], "utf8"));
const { TIMELINE_STATE: seq } = await import("../src/ui/js/timelineState.js");
const { cortesDoBanco, cortesParaSalvar } = await import("../src/ui/js/timelinePersistencia.js");

const { fps, width, height, tracks, clips } = linha.sequence;
Object.assign(seq, { fps, width, height });
seq.setTracks(tracks);
seq.applyUiStatePayload(linha.ui_state_json, { silent: true });
seq.setCuts(seq.migrateCutsToAV(cortesDoBanco(clips, fps)), { silent: true, preserveRevision: true });

// in_time/out_time são os nomes no corpo do POST; o servidor grava como in/out
const salvos = cortesParaSalvar(seq.cuts, fps).map(c => ({ ...c, in: c.in_time, out: c.out_time }));
console.log(JSON.stringify({ markers: JSON.parse(JSON.stringify(seq.buildUiStatePayload())).markers, textos: salvos.filter(c => c.type === "text") }));
process.exit(0);
