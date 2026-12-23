// Limitador de pico do mix AO VIVO: o mesmo comportamento do `alimiter` que fecha o áudio do
// export (grafo_audio.py: limit=0.977, attack 5 ms, release 50 ms, level=disabled).
//
// Abaixo do teto o sinal passa intacto (só atrasa os 5 ms da janela de antecipação). Quando um
// pico vai passar do teto, o ganho desce em linha reta até ele e volta a 1 em linha reta.
// O player só liga este nó quando a timeline tem clipe com reforço acima de 0 dB.

const LIMITE_PADRAO = 0.977;
const ATAQUE_S = 0.005;
const LIBERACAO_S = 0.05;

/** Núcleo sem WebAudio: processa blocos de canais Float32Array (o teste em Node usa direto). */
export class LimitadorMix {
    constructor(taxa, limite = LIMITE_PADRAO) {
        this.limite = limite;
        this.janela = Math.max(2, Math.floor(taxa * ATAQUE_S));
        this.liberacaoAmostras = taxa * LIBERACAO_S;
        this.buffers = [];
        this.pos = 0;      // posição de escrita no anel
        this.quadro = 0;   // quadro que está entrando
        this.ganho = 1;
        this.passo = 0;    // variação do ganho por quadro
        this.alvos = [];   // picos à frente: { t: quadro em que sai, ganho }
    }

    _novoPico(ganhoAlvo) {
        const t = this.quadro + this.janela - 1;
        const passo = (ganhoAlvo - this.ganho) / this.janela;
        if (passo < this.passo) {
            this.passo = passo;
            this.alvos = [{ t, ganho: ganhoAlvo }];
            return;
        }
        if (!this.alvos.length) return; // já sobe devagar o bastante: o pico cabe embaixo da reta
        // Mantém só os picos que de fato dobram a reta (envoltória inferior).
        while (this.alvos.length > 1) {
            const b = this.alvos[this.alvos.length - 1];
            const a = this.alvos[this.alvos.length - 2];
            if ((ganhoAlvo - b.ganho) * (b.t - a.t) > (b.ganho - a.ganho) * (t - b.t)) break;
            this.alvos.pop();
        }
        this.alvos.push({ t, ganho: ganhoAlvo });
    }

    _chegouAoPico() {
        const { ganho } = this.alvos.shift();
        this.ganho = ganho;
        const liberacao = (1 - ganho) / this.liberacaoAmostras;
        const prox = this.alvos[0];
        const ateProximo = prox ? (prox.ganho - ganho) / (prox.t - this.quadro) : Infinity;
        if (ateProximo < liberacao) {
            this.passo = ateProximo;
        } else {
            this.passo = liberacao;
            this.alvos = [];
        }
    }

    processar(entrada, saida) {
        const canais = saida.length;
        const n = saida[0].length;
        while (this.buffers.length < canais) this.buffers.push(new Float32Array(this.janela));
        for (let i = 0; i < n; i++) {
            let pico = 0;
            for (let c = 0; c < canais; c++) {
                const x = (entrada && entrada[c] && entrada[c][i]) || 0;
                this.buffers[c][this.pos] = x;
                const a = x < 0 ? -x : x;
                if (a > pico) pico = a;
            }
            if (pico > this.limite) this._novoPico(this.limite / pico);

            this.pos = (this.pos + 1) % this.janela; // agora aponta para o quadro mais antigo
            this.ganho += this.passo;
            for (let c = 0; c < canais; c++) {
                const y = this.buffers[c][this.pos] * this.ganho;
                saida[c][i] = Math.max(-this.limite, Math.min(this.limite, y));
            }
            if (this.alvos.length && this.alvos[0].t <= this.quadro) this._chegouAoPico();
            if (this.ganho >= 1) {
                this.ganho = 1;
                this.passo = 0;
                this.alvos = [];
            }
            this.quadro++;
        }
    }
}

if (typeof registerProcessor === "function") {
    registerProcessor("capiau-audio-limitador", class extends AudioWorkletProcessor {
        constructor() {
            super();
            this._nucleo = new LimitadorMix(sampleRate);
        }

        process(inputs, outputs) {
            if (outputs[0] && outputs[0][0]) this._nucleo.processar(inputs[0], outputs[0]);
            return true;
        }
    });
}
