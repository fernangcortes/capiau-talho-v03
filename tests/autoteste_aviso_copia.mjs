// Autoteste: aviso de cópia de trabalho cortada na biblioteca e na ficha.
// Execução: node tests/autoteste_aviso_copia.mjs
import assert from "node:assert/strict";
import { avisoDaCopia, marcarCopiasCortadas, seloDaCopiaHtml } from "../src/ui/js/avisoCopia.js";

const avisos = {
    525: { estado: "cortada", copia_s: 10.08, original_s: 528.03 },
    545: { estado: "ilegivel", copia_s: 0, original_s: 680.7 }
};
const videos = [
    { id: 525 }, { id: 545 }, { id: 7 },
    { id: "s1", is_subclip: true, parent_video_id: 525, in: 2, out: 9 },
    { id: "s2", is_subclip: true, parent_video_id: 525, in: 60, out: 70 }
];

assert.equal(marcarCopiasCortadas(videos, avisos), true);
assert.deepEqual(videos.map(v => Boolean(v.aviso_copia)), [true, true, false, false, true],
    "subclipe só ganha o aviso quando passa do fim da cópia");
assert.equal(marcarCopiasCortadas(videos, avisos), false, "nada mudou: não redesenha a biblioteca");

const cortada = avisoDaCopia(videos[0]);
assert.equal(cortada.selo, "CÓPIA CORTADA");
assert.ok(cortada.texto.includes("vai até 0:10") && cortada.texto.includes("tem 8:48"), cortada.texto);
assert.equal(avisoDaCopia(videos[1]).selo, "CÓPIA NÃO ABRE");
assert.equal(avisoDaCopia(videos[2]), null);

assert.ok(seloDaCopiaHtml(videos[0]).includes("CÓPIA CORTADA"));
assert.equal(seloDaCopiaHtml(videos[2]), "", "cópia inteira não ganha selo");

assert.equal(marcarCopiasCortadas(videos, {}), true);
assert.ok(videos.every(v => !("aviso_copia" in v)), "cópia refeita: o aviso some");

console.log("autoteste_aviso_copia: OK");
