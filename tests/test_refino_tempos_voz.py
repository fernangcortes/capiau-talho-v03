"""Refino dos tempos das palavras do ASR pela voz do áudio (Estágio 4B).

Cada caso reproduz, com energia sintética a cada 10 ms, um erro medido na timeline 70 do
Making of Monstro (projeto 2) ou um falso positivo encontrado ao rodar o refino em 7 entrevistas.
"""
import copy

import numpy as np
import pytest

from src.transcription.refino_tempos import mascara_voz, refinar_tempos_palavras

PASSO = 0.01
SILENCIO_DB = -60.0
VOZ_DB = -20.0
FRACA_DB = -52.0  # piso + 8 dB: só conta como voz colada a voz forte


def _energia(duracao_s, trechos):
    """Silêncio com ruído leve e determinístico + trechos `(ini, fim, dB)`."""
    n = int(round(duracao_s / PASSO))
    rng = np.random.default_rng(7)
    en = SILENCIO_DB + rng.uniform(-1.0, 1.0, n)
    for a, b, db in trechos:
        en[int(round(a / PASSO)):int(round(b / PASSO))] = db + rng.uniform(-1.0, 1.0, int(round(b / PASSO)) - int(round(a / PASSO)))
    return en.astype(np.float32)


def _w(word, s, e):
    return {"word": word, "start_time": s, "end_time": e, "speaker_id": "A", "confidence": 0.99}


def _por_palavra(out):
    return {f"{i}:{p['word']}": p for i, p in enumerate(out)}


def test_colapso_redistribuido_pela_voz():
    """Vídeo 554 (Luciana): "de uma história de atriz, e, ao mesmo tempo," espremido em 0,26 s
    (20 ms por palavra) numa pausa; a fala real vem depois, por ~1,7 s."""
    en = _energia(7.0, [(1.0, 2.40, VOZ_DB), (2.80, 3.10, VOZ_DB), (3.15, 3.80, VOZ_DB),
                        (3.85, 4.50, VOZ_DB), (4.56, 5.60, VOZ_DB)])
    colapsadas = ["uma", "história", "de", "atriz,", "e,", "ao", "mesmo", "tempo,"]
    palavras = [_w("atriz,", 2.06, 2.54), _w("de", 2.54, 2.64)]
    palavras += [_w(t, round(2.64 + 0.02 * k, 2), round(2.66 + 0.02 * k, 2)) for k, t in enumerate(colapsadas)]
    palavras += [_w("tempo", 4.56, 4.76), _w("amplia", 4.76, 5.08)]

    out, ajustes = refinar_tempos_palavras(palavras, en)
    bloco = out[1:10]
    assert [p["tempo_refinado"] for p in bloco] == ["COLAPSO_REDISTRIBUIDO"] * 9
    assert bloco[0]["start_time"] == pytest.approx(2.80, abs=0.02), "o bloco começa onde a voz começa"
    assert all(p["end_time"] - p["start_time"] >= 0.05 for p in bloco), "ninguém fica com 20 ms"
    assert all(a["end_time"] <= b["start_time"] + 1e-9 for a, b in zip(bloco, bloco[1:])), "sem sobreposição"
    assert bloco[-1]["end_time"] <= 4.56 + 1e-9, "não invade a palavra seguinte"
    # O ASR original fica guardado; vizinhas certas não mudam.
    assert bloco[0]["start_time_asr"] == 2.54 and bloco[0]["end_time_asr"] == 2.64
    assert out[0]["start_time"] == 2.06 and "tempo_refinado" not in out[0]
    assert out[10]["start_time"] == 4.56 and "tempo_refinado" not in out[10]
    assert len(ajustes) == 9


def test_inicio_no_silencio_vai_para_a_voz():
    """Vídeo 17: "Porque" começa 0,38 s antes da voz. A auditoria só avisava acima de 0,40 s."""
    en = _energia(5.0, [(0.0, 0.50, VOZ_DB), (2.28, 4.0, VOZ_DB)])
    palavras = [_w("antes.", 0.10, 0.45), _w("Porque", 1.90, 2.42), _w("eu", 2.42, 2.44), _w("nunca", 2.44, 2.62)]
    out, _ = refinar_tempos_palavras(palavras, en)
    assert out[1]["start_time"] == pytest.approx(2.25, abs=0.015), "1 quadro antes da voz (2,28 s)"
    assert out[1]["end_time"] == 2.42
    assert out[1]["tempo_refinado"] == "INICIO_NA_VOZ"
    assert [p["start_time"] for p in out[2:]] == [2.42, 2.44]


def test_palavra_na_cauda_da_anterior_vai_para_a_fala_seguinte():
    """Vídeo 6 (Virshna): "arte." termina, a voz decai, e o ASR põe o "E" nessa cauda, 0,6 s antes
    do "eu". O "E" vai para o recomeço da voz, colado no "eu"."""
    en = _energia(5.0, [(0.50, 1.60, VOZ_DB), (1.60, 1.95, FRACA_DB), (2.60, 4.0, VOZ_DB)])
    palavras = [_w("de", 0.80, 0.96), _w("arte.", 0.96, 1.59), _w("E", 1.92, 2.07), _w("eu", 2.65, 2.68), _w("sou", 2.88, 2.97)]
    out, _ = refinar_tempos_palavras(palavras, en)
    e, eu = out[2], out[3]
    assert e["start_time"] == pytest.approx(2.57, abs=0.015)
    assert e["end_time"] <= eu["start_time"] + 1e-9
    assert eu["end_time"] == 2.68
    assert "tempo_refinado" not in out[1], "a palavra de fim de frase, com voz própria, fica"


def test_palavra_com_pontuacao_no_silencio_fica_na_frase_anterior():
    """Vídeo 17: "é Bi, ou Júlia" — o ASR põe "Bi," no silêncio DEPOIS da fala dela. Empurrar "Bi,"
    para a voz seguinte atrasava o "ou" em 0,35 s. A pontuação diz que ela fecha a frase anterior."""
    en = _energia(4.0, [(0.0, 1.38, VOZ_DB), (1.85, 3.0, VOZ_DB)])
    palavras = [_w("é", 0.77, 1.67), _w("Bi,", 1.67, 1.73), _w("ou", 1.73, 2.33), _w("Júlia", 2.33, 2.51)]
    out, _ = refinar_tempos_palavras(palavras, en)
    assert out[1]["start_time"] == 1.67 and "tempo_refinado" not in out[1]
    assert out[2]["start_time"] == pytest.approx(1.82, abs=0.015), "o 'ou' começa no silêncio: vai para a voz"


def test_comeco_baixinho_da_fala_nao_atrasa_a_palavra():
    """Vídeo 17: "estamos" começa baixinho (8 dB acima do piso) antes da voz forte. Com um limiar
    só, a palavra era atrasada 0,24 s; com histerese o começo fraco colado à voz conta como fala."""
    en = _energia(4.0, [(0.0, 0.4, VOZ_DB), (1.06, 1.30, FRACA_DB), (1.30, 2.0, VOZ_DB)])
    palavras = [_w("isso,", 0.1, 0.38), _w("estamos", 1.06, 1.40), _w("aqui.", 1.40, 1.80)]
    out, ajustes = refinar_tempos_palavras(palavras, en)
    assert ajustes == []
    assert out[1]["start_time"] == 1.06


def test_palavra_falada_baixinho_nao_e_empurrada():
    """Vídeo 8: "alguns" é falado baixinho (quase sem voz forte) num trecho de voz que nasce nela.
    Não é cauda da anterior: nem ela nem "trechos," podem ser empurradas."""
    trechos = [(0.0, 0.50, VOZ_DB), (0.66, 0.87, FRACA_DB), (0.70, 0.72, VOZ_DB), (1.02, 1.60, VOZ_DB)]
    en = _energia(4.0, trechos)
    palavras = [_w("tem", 0.10, 0.45), _w("alguns", 0.74, 1.00), _w("trechos,", 1.00, 1.50)]
    out, _ = refinar_tempos_palavras(palavras, en)
    assert out[1]["start_time"] == 0.74 and out[2]["start_time"] == 1.00


def test_sem_contraste_nada_muda():
    """Ruído alto o tempo todo (sem distinguir fala de fundo): nenhum ajuste."""
    rng = np.random.default_rng(3)
    en = (-40.0 + rng.uniform(-3.0, 3.0, 500)).astype(np.float32)
    palavras = [_w("a", 1.0, 1.02), _w("b", 1.02, 1.04), _w("c", 1.04, 1.06), _w("Porque", 2.0, 2.5)]
    out, ajustes = refinar_tempos_palavras(palavras, en)
    assert ajustes == [] and [p["start_time"] for p in out] == [1.0, 1.02, 1.04, 2.0]


def test_sem_energia_devolve_copia_igual_e_nao_altera_entrada():
    palavras = [_w("Porque", 1.90, 2.42)]
    original = copy.deepcopy(palavras)
    out, ajustes = refinar_tempos_palavras(palavras, None)
    assert out == original and ajustes == [] and out[0] is not palavras[0]
    en = _energia(5.0, [(2.28, 4.0, VOZ_DB)])
    refinar_tempos_palavras(palavras, en)
    assert palavras == original, "a lista de entrada nunca é alterada"


def test_offset_da_extracao_com_seek():
    """A energia extraída com -ss começa no instante `offset_s` da fonte."""
    en = _energia(5.0, [(0.0, 0.5, VOZ_DB), (2.28, 4.0, VOZ_DB)])
    palavras = [_w("Porque", 101.90, 102.42)]
    out, _ = refinar_tempos_palavras(palavras, en, offset_s=100.0)
    assert out[0]["start_time"] == pytest.approx(102.25, abs=0.015)


def test_nunca_adianta_inicio():
    en = _energia(7.0, [(0.3, 1.0, VOZ_DB), (1.6, 1.9, FRACA_DB), (2.5, 3.5, VOZ_DB), (4.2, 6.0, VOZ_DB)])
    palavras = [_w("um", 0.2, 0.5), _w("dois", 0.5, 1.2), _w("e", 1.7, 1.8), _w("tres", 2.6, 3.0),
                _w("x", 3.9, 3.92), _w("y", 3.92, 3.94), _w("z", 3.94, 3.96), _w("fim.", 5.0, 5.8)]
    out, _ = refinar_tempos_palavras(palavras, en)
    for antes, depois in zip(palavras, out):
        assert depois["start_time"] >= antes["start_time"] - 1e-9


def test_mascara_voz_fecha_oclusao_e_ignora_estalo():
    en = _energia(6.0, [(1.0, 1.50, VOZ_DB), (1.55, 2.0, VOZ_DB), (3.0, 3.03, VOZ_DB)])
    voz, forte, conf = mascara_voz(en)
    assert voz[150:156].all(), "oclusão de 50 ms (p, t, k) dentro da fala é voz"
    assert not voz[295:310].any(), "estalo de 30 ms não é voz"
    assert conf[100] and forte[120]


def _ws(word, s, e, spk):
    return {"word": word, "start_time": s, "end_time": e, "speaker_id": spk, "confidence": 0.99}


def test_colapso_nao_cruza_speaker_id():
    """#7: 2 curtas de A + 2 curtas de B não formam colapso de 4; expansão à esquerda respeita falante."""
    en = _energia(5.0, [(0.8, 1.8, VOZ_DB), (2.2, 3.5, VOZ_DB)])
    palavras = [
        _ws("um", 1.00, 1.02, "A"),
        _ws("dois", 1.02, 1.04, "A"),
        _ws("três", 1.04, 1.06, "B"),
        _ws("quatro", 1.06, 1.08, "B"),
    ]
    out, ajustes = refinar_tempos_palavras(palavras, en)
    assert ajustes == []
    assert [p["start_time"] for p in out] == [1.00, 1.02, 1.04, 1.06]

    # Expansão à esquerda não absorve palavra no silêncio de outro falante.
    palavras2 = [
        _ws("antes", 1.98, 2.10, "A"),
        _ws("um", 2.10, 2.12, "B"),
        _ws("dois", 2.12, 2.14, "B"),
        _ws("três", 2.14, 2.16, "B"),
        _ws("fim.", 3.20, 3.40, "B"),
    ]
    out2, _ = refinar_tempos_palavras(palavras2, en)
    assert out2[0]["start_time"] == 1.98 and "tempo_refinado" not in out2[0]
    assert out2[1]["tempo_refinado"] == "COLAPSO_REDISTRIBUIDO"


def test_colapso_nao_retoca_palavra_ja_tocada():
    """#7: dois blocos colapsados colados não reabsorvem o final do 1º nem duplicam índice em ajustes."""
    en = _energia(6.0, [(0.5, 1.5, VOZ_DB), (2.0, 3.0, VOZ_DB), (3.5, 5.0, VOZ_DB)])
    palavras = [
        _ws("a1", 1.80, 1.82, "A"),
        _ws("a2", 1.82, 1.84, "A"),
        _ws("a3", 1.84, 1.86, "A"),
        _ws("b1", 1.86, 1.88, "B"),
        _ws("b2", 1.88, 1.90, "B"),
        _ws("b3", 1.90, 1.92, "B"),
        _ws("fim.", 4.50, 4.80, "B"),
    ]
    out, ajustes = refinar_tempos_palavras(palavras, en)
    indices = [a["indice"] for a in ajustes]
    assert len(indices) == len(set(indices)), f"Índices duplicados em ajustes: {indices}"


def test_caso_b_nao_cruza_speaker_id_nem_retoca_tocados():
    """#7: Caso B não empurra palavra de A para a fala de B nem altera palavra já tocada por colapso."""
    en = _energia(5.0, [(0.50, 1.60, VOZ_DB), (1.60, 1.95, FRACA_DB), (2.60, 4.0, VOZ_DB)])
    palavras_spk = [
        _ws("arte.", 0.96, 1.59, "A"),
        _ws("E", 1.92, 2.07, "A"),
        _ws("eu", 2.65, 2.68, "B"),
        _ws("sou", 2.88, 2.97, "B"),
    ]
    out_spk, _ = refinar_tempos_palavras(palavras_spk, en)
    assert out_spk[1]["start_time"] == 1.92 and "tempo_refinado" not in out_spk[1]

    # Mesmo falante, mas a palavra seguinte inicia um bloco de colapso (já em `tocados`).
    palavras_toc = [
        _ws("arte.", 0.96, 1.59, "A"),
        _ws("E", 1.92, 2.07, "A"),
        _ws("eu", 2.65, 2.67, "A"),
        _ws("sou", 2.67, 2.69, "A"),
        _ws("a", 2.69, 2.71, "A"),
        _ws("atriz.", 3.50, 3.80, "A"),
    ]
    out_toc, ajustes_toc = refinar_tempos_palavras(palavras_toc, en)
    assert out_toc[2]["tempo_refinado"] == "COLAPSO_REDISTRIBUIDO"
    assert out_toc[1]["start_time"] == 1.92 and "tempo_refinado" not in out_toc[1]
    indices_toc = [a["indice"] for a in ajustes_toc]
    assert len(indices_toc) == len(set(indices_toc))
