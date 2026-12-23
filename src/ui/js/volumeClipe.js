// Controle de volume do clipe: curso do slider <-> nível linear <-> texto em dB. Sem DOM.
import { NIVEL_MAXIMO_CLIPE } from "./audioCadeia.js";

export const CURSO_0DB = 75;        // posição (0..100) de 0 dB no slider
const ENCAIXE_CURSO = 2;            // arrastando, a esta distância de 0 dB o valor gruda nele
const DB_MAXIMO = 20 * Math.log10(NIVEL_MAXIMO_CLIPE);

const emDb = (nivel) => 20 * Math.log10(nivel);

/** Até 0 dB o curso é linear na amplitude, como sempre foi; acima dele é linear em dB. */
export function nivelParaCurso(nivel) {
    const n = Math.max(0, Math.min(NIVEL_MAXIMO_CLIPE, Number(nivel) || 0));
    if (n <= 1) return n * CURSO_0DB;
    return CURSO_0DB + (emDb(n) / DB_MAXIMO) * (100 - CURSO_0DB);
}

/** Inversa de `nivelParaCurso`, com encaixe em 0 dB e passo de 0,1 dB no reforço. */
export function cursoParaNivel(curso) {
    const c = Number(curso);
    if (!Number.isFinite(c) || Math.abs(c - CURSO_0DB) <= ENCAIXE_CURSO) return 1.0;
    if (c <= 0) return 0;
    if (c >= 100) return NIVEL_MAXIMO_CLIPE;
    if (c < CURSO_0DB) return Math.round((c / CURSO_0DB) * 1e4) / 1e4;
    return somarDb(1, ((c - CURSO_0DB) / (100 - CURSO_0DB)) * DB_MAXIMO);
}

/** Soma dB a um nível, em passos de 0,1 dB (teclado do slider). Do silêncio, começa em -40 dB. */
export function somarDb(nivel, delta) {
    if (nivel <= 0.01 && delta < 0) return 0;
    const db = Math.round(((nivel > 0 ? emDb(nivel) : -40) + delta) * 10) / 10;
    if (db === 0) return 1.0;
    return Math.min(NIVEL_MAXIMO_CLIPE, Math.round(Math.pow(10, db / 20) * 1e4) / 1e4);
}

/** "+13.0 dB", "0.0 dB", "-6.0 dB" ou "-∞ dB". */
export function formatarNivelDb(nivel) {
    if (!(nivel > 1e-6)) return "-∞ dB";
    const db = emDb(nivel);
    if (Math.abs(db) < 0.05) return "0.0 dB";
    return `${db > 0 ? "+" : ""}${db.toFixed(1)} dB`;
}

export function dicaVolume(nivel) {
    return `Volume: ${formatarNivelDb(nivel)} (${Math.round(nivel * 100)}%)`
        + (nivel > 1 ? " · reforço" : "") + " · Duplo clique: 0 dB";
}
