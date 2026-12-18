"""Testes unitários de scripts/asr_comparar.py (sem rede e sem modelo)."""
from scripts.asr_comparar import alinhar_lcs_tempos, normalizar, wer, wer_detalhado


def test_wer_detalhado_s_d_i():
    ref = normalizar("Eu acho que no hotel a gente vai")
    # 1 substituição ("achar"), 1 deleção ("no"), 1 inserção ("lá")
    hip = normalizar("Eu achar que hotel lá a gente vai")
    det = wer_detalhado(ref, hip)
    assert det["N"] == 8
    assert det["S"] == 1
    assert det["D"] == 1
    assert det["I"] == 1
    assert det["wer"] == round(3 / 8, 4)
    assert wer(ref, ref) == 0.0


def test_wer_detalhado_referencia_vazia():
    assert wer_detalhado([], [])["wer"] == 0.0
    det = wer_detalhado([], ["oi", "tudo"])
    assert det["wer"] == 1.0 and det["I"] == 2


def test_alinhar_lcs_tempos_mediana_e_p90():
    ref = [
        {"word": "Eu", "start_time": 0.0, "end_time": 0.2},
        {"word": "acho", "start_time": 0.2, "end_time": 0.5},
        {"word": "que", "start_time": 0.5, "end_time": 0.7},
        {"word": "sim", "start_time": 1.0, "end_time": 1.3},
    ]
    hip = [
        {"word": "Eu", "start_time": 0.05, "end_time": 0.22},
        {"word": "acho", "start_time": 0.28, "end_time": 0.55},
        {"word": "que", "start_time": 0.50, "end_time": 0.72},
        {"word": "sim", "start_time": 1.20, "end_time": 1.40},
    ]
    res = alinhar_lcs_tempos(ref, hip)
    assert res["pares"] == 4
    # deltas_ini = [0.05, 0.08, 0.00, 0.20] -> ordenado: [0.00, 0.05, 0.08, 0.20] -> med = 0.065
    assert abs(res["mediana_ini_s"] - 0.065) < 1e-4
    assert res["p90_ini_s"] > res["mediana_ini_s"]
