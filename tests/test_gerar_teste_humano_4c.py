"""Testes unitários de scripts/gerar_teste_humano_4c.py (offline, sem modelo/download)."""
import json

from scripts.gerar_teste_humano_4c import (
    gerar_bancada_html,
    selecionar_palavras_m9,
    selecionar_palavras_m9_por_motor,
)


def _palavras_falsas(prefixo: str, qtd: int = 12):
    pals = []
    t = 0.0
    for i in range(qtd):
        pals.append({
            "word": f"{prefixo}{i}",
            "start_time": round(t, 3),
            "end_time": round(t + 0.3, 3),
            "speaker_id": "Falante A",
            "confidence": 0.95,
        })
        t += 0.4
    return pals


def test_selecionar_palavras_m9_prefere_parakeet_e_distribui_entre_clipes():
    clipes = [
        {
            "id": "23",
            "label": "Clipe 23",
            "motores": {
                "nvidia_parakeet": {"palavras": _palavras_falsas("pkA", 12)},
                "assemblyai_universal_35": {"palavras": _palavras_falsas("aaA", 12)},
            },
        },
        {
            "id": "31",
            "label": "Clipe 31",
            "motores": {
                "nvidia_parakeet": {
                    "palavras": [
                        {"word": "a", "start_time": 0.0, "end_time": 0.3},       # < 2 letras
                        {"word": "curta", "start_time": 0.4, "end_time": 0.42},  # < 0.06s
                        *_palavras_falsas("pkB", 10),
                    ]
                },
                "assemblyai_universal_35": {"palavras": _palavras_falsas("aaB", 12)},
            },
        },
    ]
    itens, motor, pk_ok = selecionar_palavras_m9(clipes, total=10)
    assert motor == "nvidia_parakeet"
    assert pk_ok is True
    assert len(itens) == 10
    assert {it["clip_id"] for it in itens} == {"23", "31"}
    assert sum(1 for it in itens if it["clip_id"] == "23") == 5
    assert sum(1 for it in itens if it["clip_id"] == "31") == 5
    assert all(it["word"] not in ("a", "curta") for it in itens)
    assert all("[" in it["frase_contexto"] and "]" in it["frase_contexto"] for it in itens)


def test_selecionar_palavras_m9_fallback_quando_sem_parakeet():
    clipes = [
        {
            "id": "25",
            "label": "Clipe 25",
            "motores": {
                "whisper_turbo": {"palavras": _palavras_falsas("wh", 8)},
                "assemblyai_universal_35": {"palavras": _palavras_falsas("aa", 8)},
            },
        }
    ]
    itens, motor, pk_ok = selecionar_palavras_m9(clipes, total=4)
    assert motor == "whisper_turbo"
    assert pk_ok is False
    assert len(itens) == 4


def test_gerar_bancada_html_autocontida_e_bats(tmp_path):
    cache = tmp_path / "cache"
    saida = tmp_path / "out"
    cache.mkdir()

    (cache / "23.mp3").write_bytes(b"ID3fake-mp3-23")
    (cache / "23_assemblyai_universal_35.json").write_text(
        json.dumps({"modelo": "universal-3-5-pro", "palavras": _palavras_falsas("palavra", 10)}),
        encoding="utf-8",
    )

    res = gerar_bancada_html(
        ids=["23"],
        cache_dir=cache,
        saida_dir=saida,
        palavras_m9=6,
        sem_rodar_parakeet=True,
    )
    assert res["html_path"].is_file()
    assert res["abrir_bat"].is_file()
    assert res["regen_bat"].is_file()
    assert res["clipes"] == 1
    assert res["palavras_m9"] == 6
    assert res["parakeet_disponivel"] is False

    html = res["html_path"].read_text(encoding="utf-8")
    assert "data:audio/mpeg;base64," in html
    assert "Clipe #23" in html
    assert "REGENERAR_COM_PARAKEET.bat" in html
    assert "showSaveFilePicker" in html
    assert "btn-copy-json" in html
    assert "m9_por_motor" in html
    assert "m9-select-motor" in html
    assert "audio_ruim" in html
    assert "m9_itens_por_motor" in html
    assert res["gabarito_carregado"] == 0

    # Com gabarito_4c.json no cache -> autodetecta e pré-carrega na página
    (cache / "gabarito_4c.json").write_text(json.dumps({"23": "texto ouro humano"}), encoding="utf-8")
    (cache / "clipes_meta.json").write_text(
        json.dumps({"23": {"label": "Entrevista Teste Limpa", "descricao": "Desc custom"}}),
        encoding="utf-8",
    )
    res2 = gerar_bancada_html(
        ids=["23"],
        cache_dir=cache,
        saida_dir=saida,
        palavras_m9=6,
        sem_rodar_parakeet=True,
    )
    assert res2["gabarito_carregado"] == 1
    html2 = res2["html_path"].read_text(encoding="utf-8")
    assert "texto ouro humano" in html2
    assert "Entrevista Teste Limpa" in html2


def test_selecionar_palavras_m9_por_motor_multiplos_motores():
    clipes = [
        {
            "id": "8",
            "label": "Entrevista 8",
            "motores": {
                "nvidia_parakeet": {"palavras": _palavras_falsas("pk", 8)},
                "assemblyai_universal_35": {"palavras": _palavras_falsas("aa", 8)},
            },
        }
    ]
    mapa = selecionar_palavras_m9_por_motor(clipes, total=6)
    assert set(mapa.keys()) == {"nvidia_parakeet", "assemblyai_universal_35"}
    assert len(mapa["nvidia_parakeet"]) == 6
    assert len(mapa["assemblyai_universal_35"]) == 6
