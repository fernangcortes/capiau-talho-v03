"""Etiqueta de cor nos proxies de video ja existentes (Frente G1b, Estagio 4A).

Grava no H.264 do proxy (filtro de bitstream, SEM recodificar) a etiqueta de
cor verdadeira, tirada do ORIGINAL (regra em src/color/etiqueta_proxy.py). A
imagem nao muda: cada arquivo e conferido (etiqueta, contagem de pacotes e MD5
dos primeiros quadros decodificados) antes da troca atomica.

Roda FORA do servidor (lote dentro do servidor derruba a interface) e, ao
aplicar, com o app FECHADO: no Windows um proxy aberto pelo player nao pode ser
substituido (vira 'em_uso', sem estrago).

Uso:
    python scripts/etiquetar_proxies.py                 # simulacao: so mostra o plano
    python scripts/etiquetar_proxies.py --aplicar       # etiqueta de verdade
    python scripts/etiquetar_proxies.py --ids 12 40     # so essas midias
    python scripts/etiquetar_proxies.py --db C:/.../capiau.db --proxies C:/.../proxies

Depois de aplicar, rode `python scripts/auditar_cor.py` para o banco registrar
o novo estado dos proxies (proxy_color_range).
"""
from __future__ import annotations

import argparse
import collections
import json
import socket
import sqlite3
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from src.color import etiqueta_proxy  # noqa: E402
from src.config import CONFIG  # noqa: E402


def _app_rodando(porta: int = 8000) -> bool:
    with socket.socket() as s:
        s.settimeout(0.3)
        return s.connect_ex(("127.0.0.1", porta)) == 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--aplicar", action="store_true", help="grava de verdade (padrao: simulacao)")
    ap.add_argument("--ids", type=int, nargs="*", help="so estes video_id")
    ap.add_argument("--db", type=Path, default=CONFIG.DB_PATH)
    ap.add_argument("--proxies", type=Path, default=CONFIG.PROXIES_DIR)
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--mesmo-com-app", action="store_true",
                    help="aplica mesmo com algo ouvindo na porta 8000")
    args = ap.parse_args()

    if args.aplicar and _app_rodando() and not args.mesmo_com_app:
        print("O app parece estar rodando (porta 8000). Feche-o e rode de novo, "
              "ou use --mesmo-com-app (proxies abertos ficam como 'em_uso').")
        return 2

    con = sqlite3.connect(f"file:{args.db.as_posix()}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    sql = ("SELECT id, filename, resolution, color_space, color_primaries, color_transfer, "
           "color_range, pix_fmt FROM video")
    linhas = [dict(r) for r in con.execute(sql)]
    con.close()
    if args.ids:
        alvo = set(args.ids)
        linhas = [r for r in linhas if r["id"] in alvo]

    def _um(r):
        proxy = args.proxies / f"proxy_vid_{r['id']}.mp4"
        res = etiqueta_proxy.etiquetar_arquivo(proxy, r, aplicar=args.aplicar)
        return {"id": r["id"], "filename": r["filename"], **res}

    t0 = time.perf_counter()
    workers = args.workers if not args.aplicar else min(args.workers, 3)
    with ThreadPoolExecutor(max_workers=max(1, workers)) as ex:
        resultados = list(ex.map(_um, linhas))
    gasto = time.perf_counter() - t0

    por_estado = collections.Counter(r["estado"] for r in resultados)
    por_alvo = collections.Counter(
        (r["estado"], r.get("origem") or "-",
         "/".join((r.get("alvo") or {}).get(k, "-") for k in
                  ("color_space", "color_primaries", "color_transfer", "color_range")))
        for r in resultados)
    print(f"{'APLICADO' if args.aplicar else 'SIMULACAO'}: {len(resultados)} videos em {gasto:.1f} s "
          f"(db={args.db})")
    for estado, n in por_estado.most_common():
        print(f"  {estado:14s} {n}")
    print("\n  estado / origem / alvo (matriz/primarias/transferencia/range):")
    for (estado, origem, alvo), n in sorted(por_alvo.items(), key=lambda x: -x[1]):
        print(f"  {n:5d}  {estado:14s} {origem:10s} {alvo}")
    estranhos = [r for r in resultados if r["estado"] in ("conflito", "falhou", "em_uso")]
    for r in estranhos[:20]:
        print(f"  ! {r['id']:5d} {r['filename'][:40]:40s} {r['estado']}: {r['motivo']}")
    if len(estranhos) > 20:
        print(f"  ! ... mais {len(estranhos) - 20}")

    pasta = CONFIG.BASE_DIR / "data" / "medicoes_cor"
    pasta.mkdir(parents=True, exist_ok=True)
    log = pasta / f"etiquetar_proxies_{'aplicado' if args.aplicar else 'simulacao'}_" \
                  f"{datetime.now():%Y%m%d_%H%M%S}.json"
    log.write_text(json.dumps(resultados, indent=1, ensure_ascii=False), encoding="utf-8")
    print(f"\nlog completo: {log}")
    if args.aplicar and por_estado.get("etiquetado"):
        print("Agora rode: python scripts/auditar_cor.py   (atualiza proxy_color_range no banco)")
    return 1 if por_estado.get("falhou") else 0


if __name__ == "__main__":
    sys.exit(main())
