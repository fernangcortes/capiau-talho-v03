"""A hora em que a mídia foi feita, sem depender de o original estar por perto.

A data mora no arquivo original, e o original costuma ficar num HD que nem sempre
está ligado. Por isso ela é lida uma vez e guardada no banco (`recorded_at`); o
proxy não carrega data nenhuma. Quem precisar da hora usa `hora_da_midia`.

Preencher as datas que faltam, com o HD ligado (sem --gravar, só mostra o que faria):
    python -m src.services.hora_midia --projeto 2
    python -m src.services.hora_midia --projeto 2 --gravar --relatorio datas.json
"""
import argparse
import json
import sqlite3
from collections import Counter
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, Iterable, Optional, Tuple, Union

from src.db.connection import get_db
from src.media.ffmpeg import get_media_metadata

_EXIF_IFD = 0x8769
_EXIF_CAPTURA = (36867, 36868)  # DateTimeOriginal, DateTimeDigitized
_EXIF_MODIFICADA = 306          # DateTime: muda quando a foto é editada; só na falta das outras
_ANO_MINIMO = 1980              # antes disso é relógio zerado (o "zero" do MP4 é 1904)


@dataclass(frozen=True)
class Hora:
    instante: float  # segundos (epoch), sem fração: é o que cabe no texto guardado
    origem: str      # 'banco', 'exif', 'gravacao' ou 'arquivo'

    @property
    def texto(self) -> str:
        """Hora local, no formato em que `recorded_at` é gravado."""
        return datetime.fromtimestamp(self.instante).strftime("%Y-%m-%d %H:%M:%S")


def ler_hora(texto: Any) -> Optional[float]:
    """Texto de data e hora (banco, EXIF ou MP4) em segundos; None se não disser a hora."""
    s = str(texto or "").strip().strip("\x00")
    if len(s) < 16 or s[10] not in " T":  # só o dia não serve: viraria meia-noite para todas
        return None
    if s[4] == ":":
        s = s.replace(":", "-", 2)
    try:
        quando = datetime.fromisoformat(s)
        return float(int(quando.timestamp())) if quando.year >= _ANO_MINIMO else None
    except (ValueError, OSError, OverflowError):
        return None


def _exif(caminho: Path) -> Optional[float]:
    """Data da foto pelo EXIF. OSError (HD caiu no meio) sobe; arquivo sem EXIF dá None."""
    from PIL import Image, UnidentifiedImageError

    def datas(exif):
        captura = exif.get_ifd(_EXIF_IFD)
        return [captura.get(t) for t in _EXIF_CAPTURA] + [exif.get(_EXIF_MODIFICADA)]

    try:
        try:
            with Image.open(caminho) as img:  # JPEG e RAW de base TIFF (CR2, NEF, DNG, ARW)
                candidatas = datas(img.getexif())
        except UnidentifiedImageError:
            # RAW cuja imagem o Pillow não entende: o bloco EXIF ainda pode ser lido sozinho
            with open(caminho, "rb") as f:
                if f.read(4) not in (b"II*\x00", b"MM\x00*"):
                    return None
                f.seek(0)
                exif = Image.Exif()
                exif.load_from_fp(f)
                candidatas = datas(exif)
    except OSError:
        raise
    except Exception as e:
        print(f"[Hora] EXIF ilegível em {caminho.name}: {e}")
        return None
    return next((h for h in map(ler_hora, candidatas) if h is not None), None)


def hora_do_original(caminho: Path, tipo: str, meta: Optional[Dict[str, Any]] = None) -> Optional[Hora]:
    """Lê a hora no próprio arquivo original. None se ele não estiver acessível.

    `tipo` é 'photo' ou 'video'; `meta` evita um segundo ffprobe a quem já o rodou.
    """
    try:
        do_arquivo = float(int(caminho.stat().st_mtime))
        if tipo == "photo":
            dentro, origem = _exif(caminho), "exif"
        else:
            meta = meta or get_media_metadata(caminho)
            if meta.get("codec") == "unknown" and not meta.get("duration"):
                return None  # o ffprobe falhou: não sabemos se há data de gravação lá dentro
            dentro, origem = ler_hora(meta.get("creation_time")), "gravacao"
    except OSError:
        return None
    return Hora(dentro, origem) if dentro is not None else Hora(do_arquivo, "arquivo")


def hora_da_midia(recorded_at: Any, filepath: Union[str, Path, None], tipo: str,
                  abrir: bool = True) -> Optional[Hora]:
    """A hora da mídia: a guardada no banco e, na falta dela, a do original. None = não se sabe.

    `abrir=False` fica na hora do arquivo, sem ler EXIF nem chamar o ffprobe: é para
    listas longas numa rota da interface, onde a hora só serve para ordenar.
    """
    guardada = ler_hora(recorded_at)
    if guardada is not None:
        return Hora(guardada, "banco")
    if not filepath:
        return None
    if abrir:
        return hora_do_original(Path(filepath), tipo)
    try:
        return Hora(float(int(Path(filepath).stat().st_mtime)), "arquivo")
    except OSError:
        return None


def guardar_datas(conn: sqlite3.Connection, tabela: str, datas: Iterable[Tuple[str, int]]) -> int:
    """Grava pares (texto, id) só onde ainda não há data. Devolve quantas gravou."""
    if tabela not in ("photo", "video"):
        raise ValueError(tabela)
    return sum(conn.execute(
        f"UPDATE {tabela} SET recorded_at = ? WHERE id = ? AND TRIM(IFNULL(recorded_at, '')) = ''",
        par).rowcount for par in datas)


def preencher_datas(project_id: int, gravar: bool = False) -> Dict[str, Any]:
    """Lê nos originais acessíveis as datas que faltam no projeto. Pode ser repetida."""
    resultado: Dict[str, Any] = {"itens": []}
    for tabela, nome in (("photo", "fotos"), ("video", "videos")):
        with get_db() as conn:
            linhas = conn.execute(f"SELECT id, filename, filepath, recorded_at FROM {tabela} "
                                  "WHERE project_id = ? ORDER BY id", (project_id,)).fetchall()
        conta, novas = Counter(), []
        for r in linhas:
            if str(r["recorded_at"] or "").strip():
                conta["ja_tinham"] += 1
                continue
            hora = hora_do_original(Path(r["filepath"]), tabela)
            conta[hora.origem if hora else "sem_acesso"] += 1
            if hora:
                novas.append((hora.texto, r["id"]))
                resultado["itens"].append({"tipo": tabela, "id": r["id"], "arquivo": r["filename"],
                                           "data": hora.texto, "origem": hora.origem})
        # Só depois de ler tudo: o HD é lento e o banco não pode ficar preso esperando
        if gravar and novas:
            with get_db() as conn:
                guardar_datas(conn, tabela, novas)
        resultado[nome] = dict(conta)
    return resultado


def main() -> None:
    p = argparse.ArgumentParser(description="Guarda no banco a data dos originais que estiverem acessíveis.")
    p.add_argument("--projeto", type=int, required=True)
    p.add_argument("--gravar", action="store_true", help="sem isto, só mostra o que faria")
    p.add_argument("--relatorio", type=Path, help="JSON com a data de cada mídia e de onde ela veio")
    a = p.parse_args()
    r = preencher_datas(a.projeto, a.gravar)
    if a.relatorio:
        a.relatorio.write_text(json.dumps(r, ensure_ascii=False, indent=1), encoding="utf-8")
    print("GRAVADO" if a.gravar else "ENSAIO (nada foi gravado; use --gravar)")
    for nome in ("fotos", "videos"):
        print(f"  {nome}: {r[nome]}")


if __name__ == "__main__":
    main()
