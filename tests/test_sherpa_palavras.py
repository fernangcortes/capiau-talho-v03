"""Testes unitários de junção de tokens, janelas no silêncio e remendo (sem modelo/rede)."""
import math

import numpy as np

from src.transcription.sherpa_palavras import (
    emendar_trecho,
    janelas_por_silencio,
    reconhecer_longo,
    tokens_para_palavras,
    trechos_perdidos,
)


class _ResultadoFalso:
    def __init__(self, tokens, timestamps, durations=None, ys_log_probs=None):
        self.tokens = tokens
        self.timestamps = timestamps
        self.durations = durations
        self.ys_log_probs = ys_log_probs


class _StreamFalso:
    def __init__(self):
        self.samples = None
        self.result = None

    def accept_waveform(self, sr, samples):
        self.samples = (sr, samples)


class _ReconhecedorFalso:
    def __init__(self, respostas):
        self.respostas = list(respostas)
        self.chamadas = 0

    def create_stream(self):
        return _StreamFalso()

    def decode_stream(self, stream):
        idx = min(self.chamadas, len(self.respostas) - 1)
        self.chamadas += 1
        stream.result = self.respostas[idx]


def test_prefixo_espaco_e_unicode_geram_mesmas_palavras():
    ts = [0.0, 0.16, 0.24, 0.40]
    dur = [0.16, 0.08, 0.16, 0.16]
    lp = [-0.1, -0.2, -0.05, -0.1]

    p_esp, ok1 = tokens_para_palavras([" A", "man", "hã", " cedo"], ts, dur, lp)
    p_u, ok2 = tokens_para_palavras(["\u2581A", "man", "hã", "\u2581cedo"], ts, dur, lp)

    assert ok1 is True and ok2 is True
    assert [w["word"] for w in p_esp] == ["Amanhã", "cedo"]
    assert p_esp == p_u
    assert p_esp[0]["start"] == 0.0
    assert p_esp[0]["end"] == 0.40
    assert 0.85 <= p_esp[0]["confidence"] <= 1.0


def test_pontuacao_colada_isolada_abre_aspas_numeros_e_hifen():
    tokens = [" “", " guarda", "-", "chuva", "”", " —", " 1", ",", "5", "!"]
    ts = [0.1 * i for i in range(len(tokens))]
    dur = [0.08] * len(tokens)

    palavras, ok = tokens_para_palavras(tokens, ts, dur)
    assert ok is False
    assert [p["word"] for p in palavras] == ["“guarda-chuva”—", "1,5!"]
    assert all(p["confidence"] == 1.0 for p in palavras)


def test_abre_parentese_isolado_cola_na_proxima_e_pontuacao_isolada_na_anterior():
    tokens = [" (", "teste", ")", " —", " fim", " ?"]
    ts = [0.1, 0.2, 0.4, 0.5, 0.7, 0.9]
    palavras, _ = tokens_para_palavras(tokens, ts, durations=None, teto_duracao_s=0.32)
    assert [p["word"] for p in palavras] == ["(teste)—", "fim?"]


def test_duracao_ausente_ou_zero_usa_proximo_inicio_com_teto():
    tokens = [" Olá", " mundo", " final"]
    ts = [1.0, 1.15, 2.0]
    palavras, _ = tokens_para_palavras(tokens, ts, durations=[0.0, 0.0, 0.0], teto_duracao_s=0.32)
    assert palavras[0]["start"] == 1.0 and palavras[0]["end"] == 1.15
    assert palavras[1]["start"] == 1.15 and palavras[1]["end"] == 1.47  # 1.15 + 0.32 < 2.0
    assert palavras[2]["start"] == 2.0 and palavras[2]["end"] == 2.32


def test_deslocamento_e_monotonicidade_nunca_regridem():
    tokens = [" um", " dois"]
    ts = [0.5, 0.2]  # timestamp fora de ordem simulado
    palavras, _ = tokens_para_palavras(tokens, ts, durations=[0.1, 0.1], deslocamento_s=10.0)
    assert palavras[0]["start"] == 10.5
    assert palavras[1]["start"] >= palavras[0]["start"]
    assert palavras[1]["end"] >= palavras[1]["start"]


def test_janelas_por_silencio_corta_no_bloco_mais_quieto_e_soma_exata():
    sr = 16000
    # 55 s com fala/ruído forte, exceto silêncio exato entre 26.2 s e 26.8 s
    rng = np.random.default_rng(42)
    audio = (rng.normal(0.0, 0.25, size=55 * sr)).astype(np.float32)
    audio[int(26.2 * sr):int(26.8 * sr)] = 0.0

    janelas = janelas_por_silencio(audio, taxa=sr, alvo_s=25.0, busca_s=4.0, bloco_ms=100)
    assert len(janelas) == 2
    assert janelas[0][0] == 0 and janelas[1][1] == len(audio)
    assert janelas[0][1] == janelas[1][0]
    soma = sum(b - a for a, b in janelas)
    assert soma == len(audio)
    corte_s = janelas[0][1] / sr
    assert 26.2 <= corte_s <= 26.8


def test_janelas_vazio_e_curto():
    assert janelas_por_silencio(np.array([], dtype=np.float32)) == []
    curto = np.ones(16000 * 10, dtype=np.float32)
    assert janelas_por_silencio(curto, taxa=16000, alvo_s=25.0) == [(0, len(curto))]


def test_reconhecer_longo_multi_janela_com_deslocamento():
    sr = 16000
    audio = np.ones(sr * 52, dtype=np.float32) * 0.1
    # Silêncio em torno de 25 s
    audio[sr * 24:sr * 26] = 0.0
    rec = _ReconhecedorFalso([
        _ResultadoFalso([" janela", " um"], [1.0, 2.0], [0.2, 0.2], [-0.1, -0.2]),
        _ResultadoFalso([" janela", " dois"], [0.5, 1.5], [0.2, 0.2], [-0.1, -0.2]),
    ])
    progresso = []
    palavras, ok = reconhecer_longo(
        rec, audio, taxa=sr, alvo_s=25.0, busca_s=4.0,
        progresso=lambda a, b: progresso.append((a, b)), remendar_lacunas=False
    )
    assert ok is True
    assert progresso == [(1, 2), (2, 2)]
    assert [p["word"] for p in palavras] == ["janela", "um", "janela", "dois"]
    assert palavras[2]["start"] > 24.0
    assert all(palavras[i]["start"] <= palavras[i + 1]["start"] for i in range(len(palavras) - 1))


def test_trechos_perdidos_e_emendar_trecho_sem_duplicar():
    sr = 16000
    audio = np.zeros(sr * 10, dtype=np.float32)
    t = np.linspace(0, 10, sr * 10, dtype=np.float32)
    # Burst forte entre 3.0 s e 6.0 s sem palavras reconhecidas
    audio[sr * 3:sr * 6] = 0.4 * np.sin(2 * math.pi * 440 * t[:sr * 3])
    base = [
        {"word": "antes", "start": 0.5, "end": 1.0, "confidence": 0.9},
        {"word": "depois", "start": 7.5, "end": 8.0, "confidence": 0.9},
    ]
    lacunas = trechos_perdidos(audio, base, taxa=sr, lacuna_min_s=1.5)
    assert len(lacunas) == 1
    assert 1.0 <= lacunas[0][0] <= 1.1 and 7.4 <= lacunas[0][1] <= 7.6

    novas = [
        {"word": "antes", "start": 0.6, "end": 1.0, "confidence": 0.9},  # borda próxima
        {"word": "meio", "start": 4.0, "end": 4.5, "confidence": 0.95},
        {"word": "depois", "start": 7.5, "end": 8.0, "confidence": 0.9},
    ]
    emendadas = emendar_trecho(base, novas, 1.0, 7.5)
    assert [p["word"] for p in emendadas] == ["antes", "meio", "depois"]
