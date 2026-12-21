"""Testes de integracao da rota POST /api/legendas/fonte com banco temporario (Estagio 4B E2)."""
import sqlite3
import subprocess

from src.db.schema import init_db
from src.db.repositories.narrative import NarrativeRepository
from src.services.legendas_fonte import carregar_fontes_legendas


def _criar_wav_tom_e_silencio(destino):
    # 1 s de tom 440 Hz (-15 dB) + 4 s de silencio absoluto
    cmd = [
        "ffmpeg", "-nostdin", "-v", "error", "-y",
        "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
        "-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono:d=4",
        "-filter_complex", "[0:a]volume=0.25[t];[t][1:a]concat=n=2:v=0:a=1[a]",
        "-map", "[a]", "-ar", "16000", "-ac", "1", str(destino),
    ]
    subprocess.run(cmd, check=True)


def test_carregar_fontes_legendas_com_silencio_final_e_overlap(tmp_path, monkeypatch):
    db_path = tmp_path / "test.db"
    wav_path = tmp_path / "entrevista.wav"
    _criar_wav_tom_e_silencio(wav_path)

    init_db(db_path)
    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    conn.execute(
        "INSERT INTO video (id, project_id, filename, filepath, hash, duration, fps) "
        "VALUES (10, 1, 'entrevista.wav', ?, 'hash_test_10', 5.0, 24.0)",
        (str(wav_path),),
    )
    NarrativeRepository.save_transcript_words(
        conn,
        10,
        [
            {"word": "Olá", "start_time": 0.05, "end_time": 0.4, "speaker_id": "Ana", "confidence": 0.99},
            {"word": "mundo", "start_time": 0.45, "end_time": 0.9, "speaker_id": "Beto", "confidence": 0.98},
            {"word": "Obrigado.", "start_time": 3.5, "end_time": 4.2, "speaker_id": "Ana", "confidence": 0.85},
        ],
        raw_segments=[
            {"inicio": 0.0, "fim": 0.9, "falante": "Ana"},
            {"inicio": 0.3, "fim": 0.9, "falante": "Beto"},
        ],
    )
    conn.commit()

    res = carregar_fontes_legendas(conn, [10], filtrar_alucinacao=True, auditar_voz=True)
    v = res["videos"]["10"]
    assert v["falhou"] is False
    assert len(v["palavras"]) == 3
    assert len(v["overlaps"]) >= 1
    assert any(s["indice"] == 2 and s["motivo"] == "SILENCIO_FINAL" and s["remover_padrao"] is True for s in v["suspeitas"])
    assert not any(s["indice"] == 0 and s["motivo"] == "SILENCIO_FINAL" for s in v["suspeitas"])
    conn.close()


def test_carregar_fontes_legendas_com_ranges_e_preferencia_proxy(tmp_path, monkeypatch):
    from src.services import legendas_fonte

    db_path = tmp_path / "test_ranges.db"
    proxies_dir = tmp_path / "proxies"
    proxies_dir.mkdir()
    proxy_path = proxies_dir / "proxy_vid_20.mp4"
    orig_path = tmp_path / "orig_20.wav"
    _criar_wav_tom_e_silencio(orig_path)
    _criar_wav_tom_e_silencio(proxy_path)
    monkeypatch.setattr(legendas_fonte.CONFIG, "PROXIES_DIR", proxies_dir)

    init_db(db_path)
    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    conn.execute(
        "INSERT INTO video (id, project_id, filename, filepath, hash, duration, fps) "
        "VALUES (20, 1, 'orig_20.wav', ?, 'hash_test_20', 120.0, 24.0)",
        (str(orig_path),),
    )
    NarrativeRepository.save_transcript_words(
        conn,
        20,
        [
            {"word": "Fora", "start_time": 0.2, "end_time": 0.5, "speaker_id": "Ana", "confidence": 0.99},
            {"word": "Dentro", "start_time": 3.0, "end_time": 3.3, "speaker_id": "Ana", "confidence": 0.40},
            {"word": "Tarde", "start_time": 115.0, "end_time": 115.5, "speaker_id": "Ana", "confidence": 0.99},
        ],
    )
    conn.commit()

    # Confirma preferencia pelo proxy
    row = conn.execute("SELECT id, filepath FROM video WHERE id = 20").fetchone()
    assert legendas_fonte._resolver_arquivo_audio(row) == proxy_path

    # Com range longe dos ultimos 60 s, nao executa silencedetect
    chamadas_silencio = []
    orig_sil = legendas_fonte._detectar_silencios_finais
    monkeypatch.setattr(
        legendas_fonte,
        "_detectar_silencios_finais",
        lambda *a, **k: (chamadas_silencio.append(1) or orig_sil(*a, **k)),
    )

    res = carregar_fontes_legendas(
        conn,
        [20],
        filtrar_alucinacao=True,
        auditar_voz=True,
        ranges_by_video={"20": [[2.8, 3.6]]},
    )
    v = res["videos"]["20"]
    assert chamadas_silencio == []
    assert [p["word"] for p in v["palavras"]] == ["Dentro"]
    # Indice da suspeita deve alinhar com a lista filtrada (indice 0)
    assert any(s["indice"] == 0 and s["motivo"] == "BAIXA_CONFIANCA" for s in v["suspeitas"])
    conn.close()


def _criar_wav_porque(destino):
    # tom 0–0,5 s, silêncio até 2,28 s, tom até 4,0 s, silêncio até 5,0 s
    cmd = [
        "ffmpeg", "-nostdin", "-v", "error", "-y",
        "-f", "lavfi", "-i", "sine=frequency=440:duration=0.5",
        "-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono:d=1.78",
        "-f", "lavfi", "-i", "sine=frequency=440:duration=1.72",
        "-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono:d=1.0",
        "-filter_complex",
        "[0:a]volume=0.25,aresample=16000[a0];[2:a]volume=0.25,aresample=16000[a2];"
        "[a0][1:a][a2][3:a]concat=n=4:v=0:a=1[a]",
        "-map", "[a]", "-ar", "16000", "-ac", "1", str(destino),
    ]
    subprocess.run(cmd, check=True)


def _banco_porque(tmp_path):
    db_path = tmp_path / "porque.db"
    wav_path = tmp_path / "porque.wav"
    _criar_wav_porque(wav_path)
    init_db(db_path)
    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    conn.execute(
        "INSERT INTO video (id, project_id, filename, filepath, hash, duration, fps) "
        "VALUES (30, 1, 'porque.wav', ?, 'hash_test_30', 5.0, 24.0)",
        (str(wav_path),),
    )
    NarrativeRepository.save_transcript_words(
        conn,
        30,
        [
            {"word": "antes.", "start_time": 0.10, "end_time": 0.45, "speaker_id": "C", "confidence": 0.99},
            {"word": "Porque", "start_time": 1.90, "end_time": 2.42, "speaker_id": "C", "confidence": 0.86},
            {"word": "eu", "start_time": 2.42, "end_time": 2.60, "speaker_id": "C", "confidence": 0.99},
            {"word": "nunca", "start_time": 2.60, "end_time": 3.00, "speaker_id": "C", "confidence": 0.99},
        ],
    )
    conn.commit()
    return conn


def test_fontes_refinam_inicio_pela_voz_do_audio(tmp_path):
    """Vídeo 17 da timeline 70: "Porque" 0,38 s antes da voz. A fonte da legenda já sai com o
    início na voz (com e sem intervalos da timeline) e guarda o tempo do ASR."""
    conn = _banco_porque(tmp_path)
    for ranges in (None, {"30": [[1.5, 3.5]]}):
        res = carregar_fontes_legendas(conn, [30], ranges_by_video=ranges)
        v = res["videos"]["30"]
        porque = next(p for p in v["palavras"] if p["word"] == "Porque")
        assert abs(porque["start_time"] - 2.25) <= 0.03, (ranges, porque)
        assert porque["start_time_asr"] == 1.90
        assert any(a["motivo"] == "INICIO_NA_VOZ" and v["palavras"][a["indice"]]["word"] == "Porque" for a in v["ajustes_tempo"])
    conn.close()


def test_fontes_sem_refino_mantem_tempos_do_asr(tmp_path):
    conn = _banco_porque(tmp_path)
    v = carregar_fontes_legendas(conn, [30], refinar_tempos=False)["videos"]["30"]
    assert [p["start_time"] for p in v["palavras"]] == [0.10, 1.90, 2.42, 2.60]
    assert v["ajustes_tempo"] == []
    conn.close()
