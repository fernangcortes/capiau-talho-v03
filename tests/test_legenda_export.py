"""Testes completos dos exportadores de legenda e acessibilidade (Estagio 4B E5)."""
import re
import shutil
import subprocess
import xml.etree.ElementTree as ET

from src.export import subtitles_export as se


def _seq_exemplo(fps=23.976):
    return {
        "version": 2,
        "fps": fps,
        "width": 1920,
        "height": 1080,
        "tracks": [
            {"id": "T1", "kind": "text", "hidden": False},
            {"id": "T_HID", "kind": "text", "hidden": True},
        ],
        "clips": [
            {
                "id": "gc_1",
                "type": "text",
                "textCategory": "lower_third",
                "track": "T1",
                "timeline_start": 0.0,
                "in": 0.0,
                "out": 4.0,
                "text": "Thiago Moisés",
                "subtext": "Diretor",
            },
            {
                "id": "leg_off",
                "type": "text",
                "track": "T1",
                "disabled": True,
                "timeline_start": 1.0,
                "in": 0.0,
                "out": 2.0,
                "text": "Desativada",
                "legenda": {"v": 1, "modo": "classica", "tipo": "fala"},
            },
            {
                "id": "leg_hid",
                "type": "text",
                "track": "T_HID",
                "timeline_start": 1.0,
                "in": 0.0,
                "out": 2.0,
                "text": "Pista oculta",
                "legenda": {"v": 1, "modo": "classica", "tipo": "fala"},
            },
            {
                "id": "leg_1",
                "type": "text",
                "track": "T1",
                "timeline_start": 1.0,
                "in": 0.0,
                "out": 3.0,
                "text": "Olá, eu sou o diretor do filme\ne este é o nosso making of.",
                "legenda": {
                    "v": 1,
                    "modo": "classica",
                    "tipo": "fala",
                    "posicao": "topo",
                    "ancora": "topo",
                    "falante_tag": "[Thiago]",
                    "revisao": {"status": "pendente", "tag": "ESCUTAR", "nota": "Confirmar nome"},
                },
            },
            {
                "id": "leg_som",
                "type": "text",
                "track": "T1",
                "timeline_start": 4.2,
                "in": 0.0,
                "out": 1.5,
                "text": "[música de tensão]",
                "legenda": {
                    "v": 1,
                    "modo": "classica",
                    "tipo": "som",
                    "posicao": "centro",
                    "ancora": "baixo",
                    "revisao": {"status": "revisado", "tag": "CONFIRMAR", "nota": "Já visto"},
                },
            },
            {
                "id": "leg_kara",
                "type": "text",
                "track": "T1",
                "timeline_start": 10.0,
                "in": 0.0,
                "out": 2.0,
                "text": "Um dois três quatro",
                "fontFamily": "Montserrat",
                "fontSize": 72,
                "legenda": {
                    "v": 1,
                    "modo": "dinamica",
                    "tipo": "fala",
                    "posicao": "dir",
                    "ancora": "baixo",
                    "palavras": [
                        {"t": "Um", "i": 0.0, "f": 0.4},
                        {"t": "dois", "i": 0.4, "f": 0.9},
                        {"t": "três", "i": 0.9, "f": 1.4},
                        {"t": "quatro", "i": 1.4, "f": 1.9},
                    ],
                    "cores": {"ativa": "#facc15", "apagada": "#ffffffb3"},
                    "revisao": {"status": "pendente", "tag": "CONFIRMAR", "nota": "Checar onset"},
                },
            },
        ],
    }


def test_srt_filtra_legendas_e_cc_requebra():
    seq = _seq_exemplo()
    srt = se.generate_srt(seq, somente_legendas=True, incluir_cc=False)
    assert "Thiago Moisés" not in srt
    assert "Desativada" not in srt
    assert "Pista oculta" not in srt
    assert "[música de tensão]" not in srt
    assert "[Thiago]" not in srt
    assert "00:00:01,000 --> 00:00:04,000" in srt

    srt_cc = se.generate_srt(seq, somente_legendas=True, incluir_cc=True, max_cpl=42)
    assert "[Thiago]" in srt_cc
    assert "[música de tensão]" in srt_cc


def test_vtt_escapes_e_por_palavra():
    seq = {
        "fps": 24,
        "clips": [
            {
                "id": "l1", "type": "text", "timeline_start": 0.0, "in": 0.0, "out": 2.0,
                "text": "A & B < C --> D",
                "legenda": {"v": 1, "modo": "classica", "tipo": "fala"},
            },
            _seq_exemplo()["clips"][-1],
        ],
    }
    vtt = se.generate_vtt(seq, por_palavra=True)
    assert vtt.startswith("WEBVTT")
    assert "A &amp; B &lt; C --&gt; D" in vtt
    assert "<00:00:10.400>dois" in vtt


def test_ass_sem_fade_alignment_e_soma_k():
    seq = _seq_exemplo()
    ass = se.generate_ass(seq, somente_legendas=True)
    assert "\\fad(" not in ass
    assert "LegendaTopo" in ass
    assert "\\pos(" in ass  # posição dir (Libras à direita)
    ks = [int(m) for m in re.findall(r"\{\\k(\d+)\}", ass)]
    assert len(ks) == 4
    assert abs(sum(ks) - 200) <= 1  # 2.0 s == 200 cs


def test_srv3_xml_valido_com_posicoes():
    seq = _seq_exemplo()
    srv3 = se.generate_srv3(seq, somente_legendas=True, incluir_cc=True)
    root = ET.fromstring(srv3)
    assert root.tag == "timedtext"
    assert root.attrib["format"] == "3"
    wps = {el.attrib["id"]: el.attrib for el in root.findall("./head/wp")}
    assert wps["0"]["ah"] == "42"  # dir
    assert wps["1"]["ah"] == "58"  # esq
    assert wps["2"]["ah"] == "50"  # centro
    assert wps["3"]["av"] == "8" and wps["3"]["ap"] == "1"  # topo


def test_dcp_retemporizacao_quadro_a_quadro_e_xmls():
    seq = _seq_exemplo(fps=23.976)
    # Em 23.976 fps, t=10.0 s é o quadro 240 -> em 24 fps, exatamente 10.000 s (00:00:10,000 / 00:00:10:00).
    # Vamos testar 1000.0 s para ver a aceleração de 0,1% (quadro 23976 -> 999.000 s a 24 fps).
    seq_long = {
        "fps": 23.976,
        "clips": [{
            "id": "fim", "type": "text", "timeline_start": 1000.0, "in": 0.0, "out": 2.0,
            "text": "Última fala", "legenda": {"v": 1, "modo": "classica", "tipo": "fala"},
        }],
    }
    dcp_srt = se.generate_dcp_srt(seq_long, fps_origem=23.976, fps_destino=24)
    assert "00:16:39,000 --> 00:16:41,000" in dcp_srt  # 23976/24 = 999.0 s

    smpte = se.generate_smpte_xml(seq, titulo="Monstro", idioma="pt-BR", fps_origem=23.976, fps_destino=24)
    ET.fromstring(smpte)
    assert "<EditRate>24 1</EditRate>" in smpte
    assert 'FadeUpTime="00:00:00:00"' in smpte

    interop = se.generate_interop_xml(seq, titulo="Monstro", idioma="pt-BR", fps_origem=23.976, fps_destino=24)
    ET.fromstring(interop)
    assert "<Language>Portuguese</Language>" in interop


def test_revisao_md_omite_revisado():
    md = se.generate_revisao_md(_seq_exemplo(), titulo="Monstro")
    assert "Confirmar nome" in md
    assert "Checar onset" in md
    assert "Já visto" not in md

    limpa = {
        "fps": 24,
        "clips": [{
            "id": "ok", "type": "text", "timeline_start": 0, "in": 0, "out": 2, "text": "Tudo certo",
            "legenda": {"v": 1, "revisao": {"status": "revisado", "tag": "ESCUTAR", "nota": "ok"}},
        }],
    }
    assert "Nenhuma pendência" in se.generate_revisao_md(limpa, titulo="Monstro")


def test_ffmpeg_abre_srt_vtt_e_ass(tmp_path):
    if shutil.which("ffprobe") is None:
        return
    seq = _seq_exemplo()
    esperado = {"srt": "subrip", "vtt": "webvtt", "ass": "ass"}
    for ext, content in [
        ("srt", se.generate_srt(seq)),
        ("vtt", se.generate_vtt(seq)),
        ("ass", se.generate_ass(seq)),
    ]:
        p = tmp_path / f"teste.{ext}"
        p.write_text(content, encoding="utf-8")
        r = subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "stream=codec_name", "-of", "default=noprint_wrappers=1:nokey=1", str(p)],
            capture_output=True, text=True,
        )
        assert r.returncode == 0, f"ffprobe recusou .{ext}: {r.stderr}"
        assert esperado[ext] in r.stdout.strip().lower(), f"codec inesperado para .{ext}: {r.stdout!r}"


def test_ass_variantes_nao_sobrescrevem_estilo_e_dinamica_topo_usa_alignment_8():
    seq = {
        "fps": 24,
        "width": 1920,
        "height": 1080,
        "clips": [
            {
                "id": "d1", "type": "text", "timeline_start": 0.0, "in": 0.0, "out": 2.0,
                "text": "Primeira dinâmica", "fontFamily": "Montserrat", "fontSize": 68,
                "legenda": {
                    "v": 1, "modo": "dinamica", "tipo": "fala", "posicao": "centro",
                    "cores": {"ativa": "#facc15", "apagada": "#ffffff"},
                    "palavras": [{"t": "Primeira", "i": 0.0, "f": 1.0}, {"t": "dinâmica", "i": 1.0, "f": 2.0}],
                },
            },
            {
                "id": "d2", "type": "text", "timeline_start": 2.5, "in": 0.0, "out": 2.0,
                "text": "Segunda diferente", "fontFamily": "Outfit", "fontSize": 52,
                "legenda": {
                    "v": 1, "modo": "dinamica", "tipo": "fala", "posicao": "centro",
                    "cores": {"ativa": "#22c55e", "apagada": "#e5e7eb"},
                    "palavras": [{"t": "Segunda", "i": 0.0, "f": 1.0}, {"t": "diferente", "i": 1.0, "f": 2.0}],
                },
            },
            {
                "id": "d_topo", "type": "text", "timeline_start": 5.0, "in": 0.0, "out": 2.0,
                "text": "Dinâmica topo", "fontFamily": "Inter", "fontSize": 46,
                "legenda": {
                    "v": 1, "modo": "dinamica", "tipo": "fala", "posicao": "topo",
                    "cores": {"ativa": "#38bdf8", "apagada": "#f8fafc"},
                    "palavras": [{"t": "Dinâmica", "i": 0.0, "f": 1.0}, {"t": "topo", "i": 1.0, "f": 2.0}],
                },
            },
            {
                "id": "c_custom", "type": "text", "timeline_start": 7.5, "in": 0.0, "out": 2.0,
                "text": "Clássica colorida", "fontFamily": "Inter", "fontSize": 40, "color": "#ff8800",
                "legenda": {"v": 1, "modo": "classica", "tipo": "fala", "posicao": "centro"},
            },
        ],
    }
    ass = se.generate_ass(seq, somente_legendas=True)
    style_lines = [ln for ln in ass.splitlines() if ln.startswith("Style: ")]
    styles = {}
    for ln in style_lines:
        campos = ln[len("Style: "):].split(",")
        assert len(campos) == 23, f"Style com número inválido de colunas ({len(campos)}): {ln}"
        styles[campos[0]] = campos

    dial_styles = [ln.split(",")[3] for ln in ass.splitlines() if ln.startswith("Dialogue: ")]
    assert len(set(dial_styles)) == 4, f"Estilos foram sobrescritos: {dial_styles}"

    s_d1, s_d2, s_topo, s_class = [styles[n] for n in dial_styles]
    assert (s_d1[1], s_d1[2], s_d1[18]) == ("Montserrat", "68", "2")
    assert (s_d2[1], s_d2[2], s_d2[18]) == ("Outfit", "52", "2")
    assert (s_topo[1], s_topo[2], s_topo[18]) == ("Inter", "46", "8")
    assert (s_class[1], s_class[2], s_class[3], s_class[18]) == ("Inter", "40", "&H000088FF", "2")
    # Estilo padrão LegendaBase permanece intacto.
    assert styles["LegendaBase"][2] == "44" and styles["LegendaBase"][3] == "&H00FFFFFF"


def test_ass_e_vtt_por_palavra_preservam_quebra_e_falante_cc():
    seq = {
        "fps": 24,
        "clips": [
            {
                "id": "k_ln", "type": "text", "timeline_start": 0.0, "in": 0.0, "out": 2.0,
                "text": "Um dois\ntrês quatro",
                "fontFamily": "Montserrat", "fontSize": 64,
                "legenda": {
                    "v": 1, "modo": "dinamica", "tipo": "fala", "posicao": "centro",
                    "falante_tag": "[Thiago]",
                    "palavras": [
                        {"t": "Um", "i": 0.0, "f": 0.5},
                        {"t": "dois", "i": 0.5, "f": 1.0},
                        {"t": "três", "i": 1.0, "f": 1.5},
                        {"t": "quatro", "i": 1.5, "f": 2.0},
                    ],
                },
            }
        ],
    }
    ass_sem_cc = se.generate_ass(seq, somente_legendas=True, incluir_cc=False)
    assert "[Thiago]" not in ass_sem_cc
    assert "{\\k50}Um {\\k50}dois\\N{\\k50}três {\\k50}quatro" in ass_sem_cc

    ass_cc = se.generate_ass(seq, somente_legendas=True, incluir_cc=True)
    assert "[Thiago] {\\k50}Um {\\k50}dois\\N{\\k50}três {\\k50}quatro" in ass_cc
    ks = [int(m) for m in re.findall(r"\{\\k(\d+)\}", ass_cc)]
    assert abs(sum(ks) - 200) <= 1

    vtt_sem_cc = se.generate_vtt(seq, por_palavra=True, incluir_cc=False)
    assert "[Thiago]" not in vtt_sem_cc
    assert "Um <00:00:00.500>dois\n<00:00:01.000>três <00:00:01.500>quatro" in vtt_sem_cc

    vtt_cc = se.generate_vtt(seq, por_palavra=True, incluir_cc=True)
    assert "[Thiago] Um <00:00:00.500>dois\n<00:00:01.000>três <00:00:01.500>quatro" in vtt_cc


def test_ass_escape_chaves_barra_e_fonte_com_virgula(tmp_path):
    seq = {
        "fps": 24,
        "width": 1920,
        "height": 1080,
        "clips": [
            {
                "id": "esc_1", "type": "text", "timeline_start": 0.0, "in": 0.0, "out": 2.0,
                "text": "A {chaves} {\\pos(0,0)inj} C:\\novo\\N\\hora\nSegunda linha",
                "fontFamily": '"Montserrat", Arial, sans-serif',
                "fontSize": 48,
                "legenda": {"v": 1, "modo": "classica", "tipo": "fala", "posicao": "centro"},
            }
        ],
    }
    ass = se.generate_ass(seq, somente_legendas=True)
    dial = next(ln for ln in ass.splitlines() if ln.startswith("Dialogue: "))
    style_name = dial.split(",")[3]
    style_ln = next(ln for ln in ass.splitlines() if ln.startswith(f"Style: {style_name},"))
    campos = style_ln[len("Style: "):].split(",")
    assert len(campos) == 23
    assert campos[1] == "Montserrat"

    texto_ass = dial.split(",", 9)[9]
    assert "\\{chaves\\}" in texto_ass
    assert "\\{\\\u2060pos(0,0)inj\\}" in texto_ass
    assert "C:\\\u2060novo\\\u2060N\\\u2060hora\\NSegunda linha" in texto_ass

    if shutil.which("ffprobe") is not None:
        p = tmp_path / "escape.ass"
        p.write_text(ass, encoding="utf-8")
        r = subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "stream=codec_name", "-of", "default=noprint_wrappers=1:nokey=1", str(p)],
            capture_output=True, text=True,
        )
        assert r.returncode == 0, r.stderr
        assert "ass" in r.stdout.strip().lower()


def test_revisao_md_escapa_pipe_e_quebra_em_tabela():
    seq = {
        "fps": 24,
        "clips": [
            {
                "id": "p1", "type": "text", "timeline_start": 1.0, "in": 0.0, "out": 2.0,
                "text": "Esquerda | Direita\nLinha 2",
                "legenda": {
                    "v": 1,
                    "revisao": {"status": "pendente", "tag": "CONFIRMAR", "nota": "A | B\nchecar"},
                },
            }
        ],
    }
    md = se.generate_revisao_md(seq, titulo="Teste | Pipe")
    linha = next(ln for ln in md.splitlines() if ln.startswith("| 00:01.00 |"))
    assert "Esquerda \\| Direita Linha 2" in linha
    assert "A \\| B checar" in linha
    # Exatamente 3 colunas (4 pipes não escapados no total: | col1 | col2 | col3 |).
    pipes_reais = re.findall(r"(?<!\\)\|", linha)
    assert len(pipes_reais) == 4
