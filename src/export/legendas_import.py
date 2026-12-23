"""Leitor de arquivo de legenda (.ass e .srt) para os clipes de legenda do Talho.

O clipe sai de `ir_timeline.titulo`, com o bloco `legenda` que o editor, o índice e a
exportação reconhecem (o de `cuesParaClipes`, em legendaClipes.js). Só stdlib.
"""
import re
from typing import Any, Dict, List, Tuple

from src.export.ir_timeline import titulo

EXTENSOES = (".ass", ".srt")
_LETRA = 0.9  # no .ass o tamanho é a altura da linha; no CSS, o corpo da letra (Arial: 1 / 1,117)
_PADRAO = {"Fontname": "Arial", "Fontsize": "60", "PrimaryColour": "&H00FFFFFF", "OutlineColour": "&H00000000",
           "Outline": "1", "Alignment": "2", "MarginV": "40"}  # o estilo "Default" do Kdenlive


def _num(valor: Any, padrao: float = 0.0) -> float:
    try:
        return float(str(valor).strip())
    except ValueError:
        return padrao


def _tempo(texto: str) -> float:
    achado = re.fullmatch(r"\s*(\d+):(\d+):(\d+)[.,](\d+)\s*", texto)
    if not achado:
        raise ValueError(f"tempo inválido: {texto!r}")
    h, m, s, fracao = achado.groups()
    return int(h) * 3600 + int(m) * 60 + int(s) + float(f"0.{fracao}")


def _cor(texto: str) -> str:
    """&HAABBGGRR (alfa invertido) em #rrggbb ou #rrggbbaa."""
    n = int(re.sub(r"[^0-9A-Fa-f]", "", texto.upper().replace("&H", "")) or "0", 16)
    alfa = 255 - (n >> 24 & 255)
    cor = f"#{n & 255:02x}{n >> 8 & 255:02x}{n >> 16 & 255:02x}"
    return cor if alfa == 255 else f"{cor}{alfa:02x}"


def _falas_ass(texto: str) -> Tuple[List[Dict[str, Any]], Dict[str, Dict[str, str]], float]:
    """(falas, estilos por nome, altura da tela em que o arquivo foi escrito)."""
    falas, estilos, altura, secao, campos = [], {}, 0.0, "", []
    for linha in texto.splitlines():
        linha = linha.strip()
        if linha.startswith("["):
            secao, campos = linha.lower(), []
            continue
        chave, dois_pontos, valor = linha.partition(":")
        if not dois_pontos or linha.startswith(";"):
            continue
        if chave == "PlayResY":
            altura = _num(valor)
        elif chave == "Format":
            campos = [c.strip() for c in valor.split(",")]
        elif chave == "Style" and "styles" in secao:
            estilo = dict(zip(campos, (v.strip() for v in valor.split(","))))
            estilos[estilo.get("Name", "")] = estilo
        elif chave == "Dialogue" and "events" in secao and campos:
            fala = dict(zip(campos, valor.split(",", len(campos) - 1)))
            falas.append({"ini": _tempo(fala["Start"]), "fim": _tempo(fala["End"]), "texto": fala.get("Text", ""),
                          "estilo": fala.get("Style", "").strip().lstrip("*"), "camada": int(_num(fala.get("Layer"))),
                          "falante": (fala.get("Name") or fala.get("Actor") or "").strip(), "margem": _num(fala.get("MarginV"))})
    return falas, estilos, altura


def _falas_srt(texto: str) -> List[Dict[str, Any]]:
    falas = []
    for bloco in re.split(r"\n\s*\n", texto.replace("\r\n", "\n").strip()):
        linhas = bloco.split("\n")
        n = next((i for i, li in enumerate(linhas) if "-->" in li), None)
        if n is not None:
            ini, fim = linhas[n].split("-->")
            falas.append({"ini": _tempo(ini), "fim": _tempo(fim.split()[0]), "texto": "\n".join(linhas[n + 1:]),
                          "estilo": "", "camada": 0, "falante": "", "margem": 0.0})
    return falas


def ler_legendas(nome: str, texto: str, altura_tela: int, fps: float) -> Tuple[List[Dict[str, Any]], int]:
    """(clipes de legenda sem pista definida, quantas falas perderam formatação interna)."""
    texto = texto.lstrip("\ufeff")
    try:
        if nome.lower().endswith(".srt"):
            falas, estilos, altura = _falas_srt(texto), {}, 1080.0
        else:
            falas, estilos, altura = _falas_ass(texto)
    except (KeyError, ValueError, IndexError) as e:
        raise ValueError(f"O arquivo de legenda '{nome}' está incompleto ou corrompido ({e}).")
    altura = altura or 1080.0
    escala, clipes, perderam = altura_tela / altura, [], 0
    for fala in sorted(falas, key=lambda f: (f["ini"], f["camada"])):
        limpo = re.sub(r"\{[^}]*\}|</?(?:[biu]|font)\b[^>]*>", "", fala["texto"], flags=re.I)
        perderam += limpo != fala["texto"]
        limpo = re.sub(r"\\[Nn]", "\n", limpo).replace("\\h", " ").strip()
        ini, fim = (int(fala[k] * fps + 0.5) / fps for k in ("ini", "fim"))
        if not limpo or fim <= ini:
            continue
        e = {**_PADRAO, **(estilos.get(fala["estilo"]) or estilos.get("Default") or {})}
        alinha = int(_num(e["Alignment"], 2))
        lado, margem = ("baixo", "meio", "topo")[min(2, max(0, (alinha - 1) // 3))], fala["margem"] or _num(e["MarginV"])
        borda, caixa = _num(e["Outline"]) * escala, e.get("BorderStyle", "").strip() == "3"
        clipe = titulo(
            limpo, "", ini, fim - ini, textCategory="subtitle", fontFamily=e["Fontname"],
            fontSize=max(1, round(_num(e["Fontsize"], 60) * escala * _LETRA)), lineHeight=1.12,
            fontWeight="700" if _num(e.get("Bold")) else "400", fontStyle="italic" if _num(e.get("Italic")) else "normal",
            color=_cor(e["PrimaryColour"]), backgroundColor=_cor(e["OutlineColour"]) if caixa else "transparent",
            boxPadding=round(borda) if caixa else 0, boxBorderRadius=0, tracking=_num(e.get("Spacing")) * escala, posX=0,
            posY=round({"baixo": 50 - margem / altura * 100, "meio": 0.0, "topo": margem / altura * 100 - 50}[lado], 2))
        # O contorno do CSS fica metade para dentro da letra, coberto pela cor dela
        clipe.update(strokeWidth=0 if caixa else round(borda * 2, 1), strokeColor=_cor(e["OutlineColour"])[:7], source_name=nome)
        clipe["legenda"] = {
            "v": 1, "modo": "classica", "tipo": "fala", "ancora": {"meio": ""}.get(lado, lado),
            "posicao": "topo" if lado == "topo" else "centro", "idioma": "pt-BR", "falante_tag": fala["falante"],
            "fonte": {"video_id": None, "ini_s": ini, "fim_s": fim, "falante": fala["falante"], "min_conf": 1.0},
            "chave": "",  # não veio de uma transcrição: com chave, gerar de novo a marcaria como órfã
            "editada": True, "origem": "importada",  # escrita à mão: gerar legendas de novo não a apaga
            "orfa": False, "gerada_em": "", "revisao": {"status": "pendente", "tag": "", "nota": ""},
            "regras": {"cpl": 42, "linhas": 2, "cps": 17, "dur_min": 5 / 6, "dur_max": 7.0, "gap_quadros": 2},
        }
        clipes.append(clipe)
    return clipes, perderam
