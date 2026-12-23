// Reforço de volume do clipe acima de 0 dB: curso do slider, cadeia ao vivo e limitador do mix.
// Execucao: node tests/autoteste_reforco_volume.mjs
import assert from "node:assert/strict";

globalThis.sampleRate = 48000;
const cadeia = await import("../src/ui/js/audioCadeia.js");
const vol = await import("../src/ui/js/volumeClipe.js");
const { LimitadorMix } = await import("../src/ui/js/audioLimitadorWorklet.js");

const TETO = cadeia.NIVEL_MAXIMO_CLIPE;
const perto = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} x ${b}`);

// 1. Curso do slider
{
    assert.equal(vol.nivelParaCurso(1), vol.CURSO_0DB);
    assert.equal(vol.nivelParaCurso(TETO), 100);
    assert.equal(vol.cursoParaNivel(0), 0);
    assert.equal(vol.cursoParaNivel(100), TETO);
    for (const c of [73.5, 75, 76.8]) assert.equal(vol.cursoParaNivel(c), 1, `encaixe em ${c}`);
    for (const nivel of [0.1, 0.5, 0.9, 1.4125, 1.9953, 4.4668, TETO]) {
        perto(vol.cursoParaNivel(vol.nivelParaCurso(nivel)), nivel, 1e-3, "ida e volta");
    }
    let antes = -1;
    for (let c = 0; c <= 100; c += 0.1) {
        const n = vol.cursoParaNivel(c);
        assert.ok(n >= antes, `curso tem de ser crescente (${c})`);
        antes = n;
    }
    assert.equal(vol.formatarNivelDb(TETO), "+15.0 dB");
    assert.equal(vol.formatarNivelDb(1), "0.0 dB");
    assert.equal(vol.formatarNivelDb(0.5012), "-6.0 dB");
    assert.equal(vol.formatarNivelDb(0), "-∞ dB");
    // Teclado: sai de 0 dB, volta exato a 0 dB e para no teto
    assert.equal(vol.formatarNivelDb(vol.somarDb(1, 0.5)), "+0.5 dB");
    assert.equal(vol.somarDb(vol.somarDb(1, 0.5), -0.5), 1);
    assert.equal(vol.somarDb(TETO, 0.5), TETO);
    assert.equal(vol.somarDb(0, -0.5), 0);
    assert.ok(vol.somarDb(0, 0.5) > 0);
    console.log("OK 1: slider em dB, encaixe em 0 dB e teto");
}

// 2. Nível e cadeia ao vivo; o render offline não vê o reforço (o FFmpeg já o aplicou)
{
    const ef = (level, extra = {}) => [{ type: "volume", level, ...extra }];
    assert.equal(cadeia.nivelVolumeClipe(ef(2)), 2);
    assert.equal(cadeia.nivelVolumeClipe(ef(99)), TETO);
    assert.equal(cadeia.nivelVolumeClipe(ef(-1)), 0);
    assert.equal(cadeia.nivelVolumeClipe(ef(2, { disabled: true })), 1);
    assert.equal(cadeia.nivelVolumeClipe([{ type: "volume", gain: 0.18 }]), 0.18);
    assert.equal(cadeia.nivelVolumeClipe(undefined), 1);

    for (const nivel of [0, 0.5, 1]) assert.equal(cadeia.normalizarCadeiaAoVivo(ef(nivel)), null);
    const so = cadeia.normalizarCadeiaAoVivo(ef(2));
    assert.equal(cadeia.topologiaCadeia(so, false), "fonte>reforco>destino");
    const comEq = [...ef(2), { type: "audio_eq", hpf: 80 }, { type: "audio_dynamics", gate_db: -90, comp_ratio: 4 }];
    assert.equal(cadeia.topologiaCadeia(cadeia.normalizarCadeiaAoVivo(comEq), false),
        "fonte>reforco>hpf>low>mid>high>comp>makeup>destino");
    assert.equal(cadeia.normalizarEfeitosAudio(ef(2)), null);
    assert.equal(cadeia.normalizarEfeitosAudio(comEq).reforco, undefined);
    console.log("OK 2: reforço entra só na cadeia ao vivo, antes do EQ");
}

// 3. Limitador do mix
{
    const rodar = (x) => {
        const lim = new LimitadorMix(48000);
        const y = new Float32Array(x.length);
        for (let i = 0; i + 128 <= x.length; i += 128) {
            const out = [new Float32Array(128)];
            lim.processar([x.subarray(i, i + 128)], out);
            y.set(out[0], i);
        }
        return { y, atraso: lim.janela - 1, lim };
    };
    const n = 128 * 375;
    const baixo = Float32Array.from({ length: n }, (_, i) => 0.97 * Math.sin(i * 0.05));
    const b = rodar(baixo);
    for (let i = b.atraso; i < n; i++) assert.equal(b.y[i], baixo[i - b.atraso], "abaixo do teto: intacto");

    const alto = Float32Array.from({ length: n }, (_, i) => (i > 9000 && i < 24000 ? 4 : 0.5) * Math.sin(i * 0.05));
    const a = rodar(alto);
    assert.ok(a.y.every(v => Math.abs(v) <= 0.977 + 1e-6), "nunca passa do teto");
    assert.equal(a.y[n - 1], alto[n - 1 - a.atraso], "volta ao ganho 1 depois do estouro");
    assert.ok(a.lim.alvos.length === 0);

    // Entrada muda ou desconectada não pode quebrar o nó
    const out = [new Float32Array(128), new Float32Array(128)];
    new LimitadorMix(48000).processar([], out);
    assert.ok(out[1].every(v => v === 0));
    console.log("OK 3: limitador transparente abaixo do teto e firme acima");
}

// 4. Saída do mix: limitador entra e sai, e o medidor lê sempre antes dele
{
    class No {
        constructor(nome) { this.nome = nome; this.para = []; }
        connect(n) { this.para.push(n.nome); return n; }
        disconnect() { this.para = []; }
    }
    const [entrada, splitter, limitador, destino] = ["entrada", "splitter", "limitador", "destino"].map(n => new No(n));
    const medidor = { entrada, splitter };
    cadeia.ligarSaidaMedidor(medidor, destino, limitador, true);
    assert.deepEqual([entrada.para, limitador.para], [["splitter", "limitador"], ["destino"]]);
    cadeia.ligarSaidaMedidor(medidor, destino, limitador, false);
    assert.deepEqual([entrada.para, limitador.para], [["splitter", "destino"], []]);
    cadeia.ligarSaidaMedidor(medidor, destino, null, true);
    assert.deepEqual(entrada.para, ["splitter", "destino"], "sem worklet o som segue direto");
    console.log("OK 4: saída do mix com e sem limitador");
}

console.log("AUTOTESTE REFORCO DE VOLUME: OK");
