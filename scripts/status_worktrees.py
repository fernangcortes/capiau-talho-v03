#!/usr/bin/env python3
"""Inspeciona worktrees, branches ativas e colisoes potenciais em arquivos-gargalo (hotspots).

Uso:
    python scripts/status_worktrees.py
    python scripts/status_worktrees.py --json
    python scripts/status_worktrees.py --base origin/main
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

RAIZ = Path(__file__).resolve().parent.parent

HOTSPOTS: dict[str, tuple[str, ...]] = {
    "H1_PLAYER_VRAM": (
        "src/ui/js/player.js",
        "src/ui/js/renderCache.js",
    ),
    "H2_TIMELINE_STATE": (
        "src/ui/js/timelineState.js",
        "src/ui/js/timelineInteraction.js",
    ),
    "H3_SCHEMA_SQLITE": (
        "src/db/schema.py",
        "src/db/operations.py",
    ),
    "H4_CHAT_MCP_NARRATIVE": (
        "src/services/chat_agent.py",
        "src/api/routes/narrative.py",
    ),
    "H5_PANELS_INDEX": (
        "src/ui/js/sequenceIndex.js",
        "src/ui/js/panels.js",
    ),
    "H6_RENDER_CORE": (
        "src/export/video_render/modelo.py",
        "src/export/video_render/comando.py",
    ),
}

PREFIXOS_TRABALHO = (
    "feat/",
    "fix/",
    "wt/",
    "wip/",
    "claude/",
    "dsh/",
    "ccr-",
    "refactor/",
    "test/",
)


def _git(*args: str, cwd: Path = RAIZ) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["git", *args],
        cwd=cwd,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )


def _classificar_hotspots(arquivos: list[str]) -> list[str]:
    achados: list[str] = []
    norm = {a.replace("\\", "/").strip() for a in arquivos if a.strip()}
    for nome, alvos in HOTSPOTS.items():
        if any(alvo in norm for alvo in alvos):
            achados.append(nome)
    return achados


def listar_worktrees() -> list[dict[str, str]]:
    res = _git("worktree", "list", "--porcelain")
    if res.returncode != 0:
        return []
    worktrees: list[dict[str, str]] = []
    atual: dict[str, str] = {}
    for linha in res.stdout.splitlines():
        if not linha.strip():
            if atual:
                worktrees.append(atual)
                atual = {}
            continue
        chave, _, valor = linha.partition(" ")
        if chave == "branch" and valor.startswith("refs/heads/"):
            valor = valor.removeprefix("refs/heads/")
        atual[chave] = valor
    if atual:
        worktrees.append(atual)
    return worktrees


def _arquivos_modificados_wt(caminho_wt: str) -> list[str]:
    p = Path(caminho_wt)
    if not p.exists():
        return []
    res = _git("status", "--porcelain", cwd=p)
    if res.returncode != 0:
        return []
    arqs: list[str] = []
    for linha in res.stdout.splitlines():
        if len(linha) >= 4:
            item = linha[3:].strip()
            if " -> " in item:
                item = item.split(" -> ", 1)[1].strip()
            arqs.append(item)
    return arqs


def listar_branches_ativas(base: str) -> list[dict[str, object]]:
    res_base = _git("rev-parse", "--verify", base)
    ref_base = base if res_base.returncode == 0 else "HEAD"

    merged_out = _git("branch", "-a", "--merged", ref_base).stdout
    merged = {
        b.lstrip("*+ ").removeprefix("remotes/").strip()
        for b in merged_out.splitlines()
        if b.strip()
    }

    res_all = _git(
        "for-each-ref",
        "--format=%(refname:short)|%(committerdate:short)|%(subject)",
        "refs/heads",
        "refs/remotes/origin",
    )
    ativas: list[dict[str, object]] = []
    for linha in res_all.stdout.splitlines():
        if not linha.strip():
            continue
        ref, _, resto = linha.partition("|")
        data, _, assunto = resto.partition("|")
        if ref in ("main", "origin/main", "origin/HEAD") or ref.startswith("arquivo/"):
            continue
        nome_curto = ref.removeprefix("origin/")
        if ref in merged or nome_curto in merged:
            continue
        if not nome_curto.startswith(PREFIXOS_TRABALHO):
            continue
        diff_res = _git("diff", "--name-only", f"{ref_base}...{ref}")
        arquivos = [a for a in diff_res.stdout.splitlines() if a.strip()]
        ativas.append(
            {
                "branch": ref,
                "data": data,
                "assunto": assunto,
                "arquivos_alterados": len(arquivos),
                "hotspots": _classificar_hotspots(arquivos),
            }
        )
    return ativas


def detectar_hotspots(
    worktrees: list[dict[str, str]],
    branches_ativas: list[dict[str, object]],
    base: str,
) -> dict[str, list[str]]:
    donos: dict[str, list[str]] = {h: [] for h in HOTSPOTS}

    for wt in worktrees:
        caminho = wt.get("worktree", "")
        branch = wt.get("branch", "(detached)")
        arqs_wt = _arquivos_modificados_wt(caminho)
        arqs_branch: list[str] = []
        if branch not in ("main", "(detached)"):
            diff_res = _git("diff", "--name-only", f"{base}...{branch}")
            arqs_branch = diff_res.stdout.splitlines()
        for h in _classificar_hotspots(arqs_wt + arqs_branch):
            rotulo = f"worktree:{branch} ({Path(caminho).name})"
            if rotulo not in donos[h]:
                donos[h].append(rotulo)

    for b in branches_ativas:
        branch = str(b["branch"])
        for h in b.get("hotspots", []):  # type: ignore[assignment]
            rotulo = f"branch:{branch}"
            if not any(branch in d for d in donos[h]):
                donos[h].append(rotulo)

    return {h: d for h, d in donos.items() if d}


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Lista worktrees, branches ativas e colisoes de hotspots no CapIAu-Talho."
    )
    parser.add_argument("--base", default="main", help="Referencia base para diff (padrao: main)")
    parser.add_argument("--json", action="store_true", help="Saida estruturada em JSON")
    args = parser.parse_args()

    worktrees = listar_worktrees()
    branches = listar_branches_ativas(args.base)
    hotspots = detectar_hotspots(worktrees, branches, args.base)
    conflitos = {h: d for h, d in hotspots.items() if len(d) > 1}

    payload = {
        "base": args.base,
        "worktrees": worktrees,
        "branches_ativas": branches,
        "hotspots_ocupados": hotspots,
        "conflitos": conflitos,
    }

    if args.json:
        print(json.dumps(payload, ensure_ascii=False, indent=2))
        return 1 if conflitos else 0

    print("=== WORKTREES LOCAIS ===")
    for wt in worktrees:
        branch = wt.get("branch", "(detached)")
        head = wt.get("HEAD", "")[:7]
        caminho = wt.get("worktree", "")
        sujos = len(_arquivos_modificados_wt(caminho))
        print(f"  - [{branch}] {caminho} @ {head} (alteracoes locais: {sujos})")

    print("\n=== BRANCHES DE TRABALHO ATIVAS (nao mergeadas) ===")
    if not branches:
        print("  (nenhuma branch de trabalho ativa alem da main)")
    else:
        for b in branches:
            hs = ", ".join(b["hotspots"]) if b["hotspots"] else "sem hotspot"
            print(f"  - {b['branch']} ({b['data']}, {b['arquivos_alterados']} arqs, {hs})")

    print("\n=== HOTSPOTS OCUPADOS (H1-H6) ===")
    if not hotspots:
        print("  (todos os hotspots livres para nova worktree)")
    else:
        for h, donos in hotspots.items():
            marca = "CONFLITO!" if len(donos) > 1 else "ocupado"
            print(f"  - {h} [{marca}]: {', '.join(donos)}")

    if conflitos:
        print("\nALERTA: mesmo hotspot modificado em mais de uma frente simultanea!")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
