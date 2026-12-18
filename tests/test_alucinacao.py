"""Testes unitarios e sinteticos do filtro de alucinacao e auditoria de voz (Estagio 4B E2)."""
import numpy as np

from src.transcription import alucinacao


def test_tokens_sem_sentido_limite_20pct():
    ok = [{"word": "Olá"}, {"word": "mundo"}, {"word": "♪"}, {"word": "bom"}, {"word": "dia"}]
    r_ok = alucinacao.tokens_sem_sentido(ok)
    assert r_ok["falhou"] is False
    assert r_ok["proporcao"] == 0.20

    ruim = [{"word": "♪"}, {"word": "\ufffd"}, {"word": "..."}, {"word": "ok"}]
    r_ruim = alucinacao.tokens_sem_sentido(ruim)
    assert r_ruim["falhou"] is True
    assert r_ruim["ruins"] == 3


def test_silencio_final_remove_obrigado_mas_mantem_fala_media():
    palavras = [
        {"word": "Fala", "start_time": 1.0, "end_time": 1.4},
        {"word": "baixa", "start_time": 5.2, "end_time": 5.6},
        {"word": "Obrigado.", "start_time": 18.0, "end_time": 18.6},
    ]
    silencios = [(5.0, 6.0), (10.0, None)]  # meio + final
    idx_final, idx_meio = alucinacao.em_silencio_final(palavras, silencios, duracao_s=30.0)
    assert idx_final == [2]
    assert idx_meio == [1]


def test_parse_silencedetect_com_offset():
    stderr = """
    [silencedetect @ 0x1] silence_start: 2.5
    [silencedetect @ 0x1] silence_end: 4.1 | silence_duration: 1.6
    [silencedetect @ 0x1] silence_start: 10.0
    """
    res = alucinacao.parse_silencedetect(stderr, offset_s=60.0)
    assert res == [(62.5, 64.1), (70.0, None)]


def test_auditar_sincronia_detecta_inicio_adiantado_e_fim_suspeito():
    # 10 s de envelope: silencio (-60 dB) ate 3.5 s, depois voz (-20 dB) ate 4.5 s
    en = np.full(1000, -60.0, dtype=np.float32)
    en[350:450] = -20.0
    en[600:650] = -24.0  # fala baixa real a -24 dB

    palavras = [
        {"word": "Você", "start_time": 2.0, "end_time": 2.3, "confidence": 0.95},  # 1,5 s antes da voz real (3.5)
        {"word": "tá", "start_time": 3.5, "end_time": 5.5, "confidence": 0.50},    # curta durando 2 s + baixa conf
        {"word": "bem", "start_time": 6.0, "end_time": 6.3, "confidence": 0.95},   # fala real a -24 dB (OK)
    ]
    susps = alucinacao.auditar_sincronia_voz(palavras, en, passo_s=0.01)
    motivos = {(s["indice"], s["motivo"]) for s in susps}
    assert (0, "INICIO_ADIANTADO") in motivos
    assert (1, "FIM_SUSPEITO") in motivos
    assert (1, "BAIXA_CONFIANCA") in motivos
    assert not any(s["indice"] == 2 for s in susps)

    ini_item = next(s for s in susps if s["indice"] == 0 and s["motivo"] == "INICIO_ADIANTADO")
    assert 3.3 <= ini_item["inicio_sugerido_s"] <= 3.6


def test_avaliar_transcricao_detecta_loop():
    palavras = [{"word": "não", "start_time": i * 0.2, "end_time": i * 0.2 + 0.15} for i in range(8)]
    aval = alucinacao.avaliar_transcricao(palavras, filtrar_silencio_final=False, auditar_voz=False)
    assert aval["falhou"] is True
    assert aval["loop"] is not None


def test_calcular_energia_db_10ms_tom_vs_silencio():
    taxa = 16000
    t = np.linspace(0, 0.5, taxa // 2, endpoint=False)
    silencio = np.zeros_like(t, dtype=np.float32)
    tom = (0.25 * np.sin(2 * np.pi * 440.0 * t)).astype(np.float32)
    sinal = np.concatenate([silencio, tom])
    en = alucinacao.calcular_energia_db_10ms(sinal, taxa=taxa)
    assert len(en) == 100
    assert en[10] < -70.0
    assert en[70] > -20.0


def test_auditar_sincronia_com_offset_s():
    # Janela de 6 s começando em 25.0 s: silencio ate 28.5 s (idx 350), voz ate 29.5 s
    en = np.full(600, -60.0, dtype=np.float32)
    en[350:450] = -20.0
    palavras = [
        {"word": "Oi", "start_time": 27.0, "end_time": 27.4, "confidence": 0.95},
    ]
    susps = alucinacao.auditar_sincronia_voz(palavras, en, passo_s=0.01, offset_s=25.0)
    ini_item = next(s for s in susps if s["indice"] == 0 and s["motivo"] == "INICIO_ADIANTADO")
    assert 28.3 <= ini_item["inicio_sugerido_s"] <= 28.6
