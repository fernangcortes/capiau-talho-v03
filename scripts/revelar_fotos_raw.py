"""Refaz as pré-visualizações (WebP) das fotos RAW com a revelação atual (Estágio 4A).

Quando rodar: depois de mudar `color.raw_auto_bright`, ou uma vez para tirar o
auto-brilho antigo das fotos já importadas. Roda FORA do servidor (lote dentro
do servidor derruba a interface). Precisa do HD com os originais conectado.

Disco: cada WebP é refeito num arquivo temporário e troca o antigo de uma vez;
o espaço ocupado fica praticamente igual (nenhum arquivo novo permanente).
Tempo: ~1-3 s por foto em CPU. Use --limite para ir aos poucos; o script pula
o que já está com a revelação atual, então pode parar e continuar depois.

Depois dele, a paleta (palette_temp) e os embeddings CLIP das fotos continuam
com os valores antigos até serem refeitos -- etapa separada, de propósito.

    python scripts/revelar_fotos_raw.py --dry-run
    python scripts/revelar_fotos_raw.py --limite 50
    python scripts/revelar_fotos_raw.py --projeto 2
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(RAIZ))

from src.config import CONFIG  # noqa: E402
from src.db.connection import get_db  # noqa: E402
from src.db.repositories.media import MediaRepository  # noqa: E402
from src.media import image_processing as img  # noqa: E402


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--projeto", type=int, help="só fotos deste project_id")
    ap.add_argument("--limite", type=int, default=0, help="no máximo N fotos nesta rodada")
    ap.add_argument("--dry-run", action="store_true", help="só conta, não refaz nada")
    args = ap.parse_args()

    params = img.parametros_raw()
    atual = json.dumps(params)
    with get_db() as conn:
        sql = "SELECT id, filepath, raw_params_json FROM photo"
        valores: tuple = ()
        if args.projeto:
            sql += " WHERE project_id = ?"
            valores = (args.projeto,)
        linhas = [dict(r) for r in conn.execute(sql, valores).fetchall()]

    pendentes = [l for l in linhas if img.e_raw(l["filepath"] or "")
                 and (l["raw_params_json"] or "") != atual]
    print(f"Revelação atual: auto-brilho {'LIGADO' if not params['no_auto_bright'] else 'desligado'}.")
    print(f"{len(pendentes)} foto(s) RAW com revelação diferente da atual.")
    if args.limite:
        pendentes = pendentes[: args.limite]
    if args.dry_run or not pendentes:
        return 0

    feitas = falhas = ausentes = 0
    t0 = time.time()
    for n, l in enumerate(pendentes, 1):
        original = Path(l["filepath"])
        if not original.is_file():
            ausentes += 1
            continue
        destino = CONFIG.PROXIES_DIR / "photos" / f"proxy_photo_{l['id']}.webp"
        tmp = destino.with_name(destino.stem + ".tmp.webp")
        ok, usados = img.generate_photo_proxy_com_parametros(original, tmp, params=params)
        if not ok:
            falhas += 1
            continue
        tmp.replace(destino)
        with get_db() as conn:
            MediaRepository.update_photo_color(conn, l["id"], {"raw_params_json": json.dumps(usados)})
        feitas += 1
        if n % 25 == 0:
            ritmo = (time.time() - t0) / n
            print(f"  {n}/{len(pendentes)}  ~{ritmo:.1f} s/foto, faltam ~{ritmo * (len(pendentes) - n) / 60:.0f} min")
    print(f"Refeitas: {feitas}. Falhas: {falhas}. Originais fora do ar: {ausentes}.")
    return 1 if falhas else 0


if __name__ == "__main__":
    raise SystemExit(main())
