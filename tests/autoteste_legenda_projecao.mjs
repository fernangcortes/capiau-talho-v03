// tests/autoteste_legenda_projecao.mjs — 14 casos da projeção fonte -> timeline (Estágio 4B E1).
import assert from "node:assert/strict";
import { projetarPalavras } from "../src/ui/js/legendaProjecao.js";

const tracksBase = [
    { id: "V1", kind: "video", muted: false, hidden: false },
    { id: "A1", kind: "audio", muted: false, hidden: false },
    { id: "A2", kind: "audio", muted: false, hidden: false },
    { id: "T1", kind: "text", muted: false, hidden: false },
];

const w = (word, s, e, spk = "Ana", conf = 0.95) => ({ word, start_time: s, end_time: e, speaker_id: spk, confidence: conf });

// 1. P3: vídeo parceiro (link_id) NÃO duplica nem emite fala sem clipe de áudio
{
    const seq = {
        fps: 24,
        tracks: tracksBase,
        cuts: [{ id: "v1", type: "video", video_id: 1, track: "V1", timelineStartFrame: 0, in: 0, out: 5, inFrame: 0, outFrame: 120, link_id: "L1" }],
    };
    const res = projetarPalavras(seq, { 1: [w("Olá", 1, 1.5)] });
    assert.equal(res.palavras.length, 0, "P3: vídeo não emite palavras");
    assert.deepEqual(res.cortesVideo, [0, 5], "cortesVideo extrai fronteiras de vídeo");
}

// 2. Velocidade 2x
{
    const seq = {
        fps: 24,
        tracks: tracksBase,
        cuts: [{ id: "a1", type: "video", video_id: 1, track: "A1", timelineStartFrame: 48, in: 10, out: 14, speed: 2.0, inFrame: 0, outFrame: 48 }],
    };
    const res = projetarPalavras(seq, { 1: [w("Rápido", 12, 12.6)] });
    assert.equal(res.palavras.length, 1);
    assert.ok(Math.abs(res.palavras[0].ini - 3.0) < 1e-6, `2x ini esperado 3.0, obteve ${res.palavras[0].ini}`);
    assert.ok(Math.abs(res.palavras[0].fim - 3.3) < 1e-6, `2x fim esperado 3.3, obteve ${res.palavras[0].fim}`);
}

// 3. Velocidade 0.5x
{
    const seq = {
        fps: 24,
        tracks: tracksBase,
        cuts: [{ id: "a1", type: "video", video_id: 1, track: "A1", timelineStartFrame: 0, in: 0, out: 2, speed: 0.5, inFrame: 0, outFrame: 96 }],
    };
    const res = projetarPalavras(seq, { 1: [w("Devagar", 1.0, 1.5)] });
    assert.equal(res.palavras.length, 1);
    assert.ok(Math.abs(res.palavras[0].ini - 2.0) < 1e-6);
    assert.ok(Math.abs(res.palavras[0].fim - 3.0) < 1e-6);
}

// 4. Reverso ignora com aviso
{
    const seq = {
        fps: 24,
        tracks: tracksBase,
        cuts: [{ id: "a_rev", type: "video", video_id: 1, track: "A1", timelineStartFrame: 0, in: 0, out: 4, reverse: true }],
    };
    const res = projetarPalavras(seq, { 1: [w("Volta", 1, 1.5)] });
    assert.equal(res.palavras.length, 0);
    assert.ok(res.avisos.some(a => a.codigo === "REVERSO_IGNORADO"));
}

// 5. Freeze ignora com aviso
{
    const seq = {
        fps: 24,
        tracks: tracksBase,
        cuts: [{ id: "a_frz", type: "video", video_id: 1, track: "A1", timelineStartFrame: 0, in: 0, out: 4, is_freeze: true }],
    };
    const res = projetarPalavras(seq, { 1: [w("Parado", 1, 1.5)] });
    assert.equal(res.palavras.length, 0);
    assert.ok(res.avisos.some(a => a.codigo === "FREEZE_IGNORADO"));
}

// 6. J-cut e L-cut (áudio deslocado do vídeo)
{
    const seq = {
        fps: 24,
        tracks: tracksBase,
        cuts: [
            { id: "v1", type: "video", video_id: 1, track: "V1", timelineStartFrame: 48, in: 2, out: 6, inFrame: 0, outFrame: 96 },
            { id: "a1", type: "video", video_id: 1, track: "A1", timelineStartFrame: 24, in: 1, out: 7, inFrame: 0, outFrame: 144 },
        ],
    };
    const res = projetarPalavras(seq, { 1: [w("Antes", 1.5, 1.9), w("Depois", 6.2, 6.6)] });
    assert.equal(res.palavras.length, 2);
    assert.ok(Math.abs(res.palavras[0].ini - 1.5) < 1e-6); // J-cut começa 1 s antes do vídeo
    assert.ok(Math.abs(res.palavras[1].ini - 6.2) < 1e-6); // L-cut segue após o vídeo
}

// 7. Subclipe usa parent_video_id
{
    const seq = {
        fps: 24,
        tracks: tracksBase,
        cuts: [{ id: "sub1", type: "video", video_id: 99, parent_video_id: 7, track: "A1", timelineStartFrame: 0, in: 10, out: 15 }],
    };
    const res = projetarPalavras(seq, { 7: [w("Pai", 11, 11.4)] });
    assert.equal(res.palavras.length, 1);
    assert.equal(res.palavras[0].video_id, 7);
    assert.ok(Math.abs(res.palavras[0].ini - 1.0) < 1e-6);
}

// 8. P4: sobreposição na mesma pista -> primeiro clipe vence
{
    const seq = {
        fps: 24,
        tracks: tracksBase,
        cuts: [
            { id: "primeiro", type: "video", video_id: 1, track: "A1", timelineStartFrame: 0, in: 0, out: 4 },
            { id: "segundo", type: "video", video_id: 2, track: "A1", timelineStartFrame: 0, in: 0, out: 4 },
        ],
    };
    const res = projetarPalavras(seq, { 1: [w("Venceu", 1, 1.4)], 2: [w("Perdeu", 1, 1.4)] });
    assert.equal(res.palavras.length, 1);
    assert.equal(res.palavras[0].texto, "Venceu");
}

// 9. Palavra na borda: >= 50% dentro fica (aparada); < 50% sai
{
    const seq = {
        fps: 24,
        tracks: tracksBase,
        cuts: [{ id: "a1", type: "video", video_id: 1, track: "A1", timelineStartFrame: 0, in: 5.0, out: 8.0 }],
    };
    const res = projetarPalavras(seq, {
        1: [
            w("Fora", 4.4, 5.2),     // 0.2/0.8 = 25% dentro -> sai
            w("Dentro", 4.7, 5.5),   // 0.5/0.8 = 62.5% dentro -> fica aparada em 5.0..5.5
            w("MeioFim", 7.6, 8.2),  // 0.4/0.6 = 66% dentro -> fica aparada em 7.6..8.0
        ],
    });
    assert.deepEqual(res.palavras.map(p => p.texto), ["Dentro", "MeioFim"]);
    assert.ok(Math.abs(res.palavras[0].ini - 0.0) < 1e-6);
    assert.ok(Math.abs(res.palavras[1].fim - 3.0) < 1e-6);
}

// 10. Pista muda e pista oculta (P7)
{
    const tracks = [
        { id: "A1", kind: "audio", muted: true, hidden: false },
        { id: "A2", kind: "audio", muted: false, hidden: true },
    ];
    const seq = {
        fps: 24,
        tracks,
        muteHiddenTracksPlayback: true,
        cuts: [
            { id: "a1", type: "video", video_id: 1, track: "A1", timelineStartFrame: 0, in: 0, out: 4 },
            { id: "a2", type: "video", video_id: 2, track: "A2", timelineStartFrame: 0, in: 0, out: 4 },
        ],
    };
    assert.equal(projetarPalavras(seq, { 1: [w("Mudo", 1, 1.5)], 2: [w("Oculto", 1, 1.5)] }).palavras.length, 0);
    assert.equal(projetarPalavras(seq, { 1: [w("Mudo", 1, 1.5)], 2: [w("Oculto", 1, 1.5)] }, { incluirPistasMudas: true, incluirPistasOcultas: true }).palavras.length, 2);
}

// 11. Clipe disabled é ignorado
{
    const seq = {
        fps: 24,
        tracks: tracksBase,
        cuts: [{ id: "a1", type: "video", video_id: 1, track: "A1", timelineStartFrame: 0, in: 0, out: 4, disabled: true }],
    };
    assert.equal(projetarPalavras(seq, { 1: [w("Off", 1, 1.4)] }).palavras.length, 0);
}

// 12. Mesmo áudio duplicado em A1 e A2 -> deduplicado (±1 quadro)
{
    const seq = {
        fps: 24,
        tracks: tracksBase,
        cuts: [
            { id: "a1", type: "video", video_id: 1, track: "A1", timelineStartFrame: 0, in: 0, out: 4 },
            { id: "a2", type: "video", video_id: 1, track: "A2", timelineStartFrame: 0, in: 0, out: 4 },
        ],
    };
    const res = projetarPalavras(seq, { 1: [w("Eco", 1, 1.4)] });
    assert.equal(res.palavras.length, 1);
}

// 13. Extração de GCs (`lower_third`) e ignores clipes com `legenda`
{
    const seq = {
        fps: 24,
        tracks: tracksBase,
        cuts: [
            { id: "gc1", type: "text", textCategory: "lower_third", track: "T1", timelineStartFrame: 48, in: 0, out: 4 },
            { id: "leg1", type: "text", textCategory: "subtitle", track: "T1", timelineStartFrame: 120, in: 0, out: 2, legenda: { v: 1 } },
        ],
    };
    const res = projetarPalavras(seq, {});
    assert.deepEqual(res.gcs, [[2, 6]]);
}

// 14. Overlaps (4C) e suspeitas com remoção reversível
{
    const seq = {
        fps: 24,
        tracks: tracksBase,
        cuts: [{ id: "a1", type: "video", video_id: 5, track: "A1", timelineStartFrame: 0, in: 0, out: 10 }],
    };
    const res = projetarPalavras(
        seq,
        { 5: [w("Fala", 1.0, 1.4), w("Obrigado.", 8.0, 8.5)] },
        {
            overlapsPorVideo: { 5: [{ start_s: 0.9, end_s: 1.5 }] },
            suspeitasPorVideo: { 5: [{ indice: 1, motivo: "SILENCIO_FINAL", remover_padrao: true }] },
        }
    );
    assert.equal(res.palavras.length, 1);
    assert.equal(res.palavras[0].overlapping, true);
    const comAluc = projetarPalavras(
        seq,
        { 5: [w("Fala", 1.0, 1.4), w("Obrigado.", 8.0, 8.5)] },
        {
            suspeitasPorVideo: { 5: [{ indice: 1, motivo: "SILENCIO_FINAL", remover_padrao: true }] },
            aplicarRemocaoSuspeitas: false,
        }
    );
    assert.equal(comAluc.palavras.length, 2, "remoção é reversível");
}

console.log("OK autoteste_legenda_projecao.mjs (14 casos)");
