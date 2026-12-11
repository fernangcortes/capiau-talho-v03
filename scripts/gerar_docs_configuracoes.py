#!/usr/bin/env python3
"""Gera a referência completa das configurações do painel a partir do catálogo (AST).

Não importa o projeto: lê src/services/settings_registry.py por análise estática, então roda
sem dependências (inclusive no CI). Valores que não são literais (ex.: CONFIG.TEXT_MODEL)
aparecem como a expressão do código.

Uso:
    python scripts/gerar_docs_configuracoes.py           grava o arquivo
    python scripts/gerar_docs_configuracoes.py --check   sai com código 1 se estiver desatualizado

Escreve somente ENTRE os marcadores <!-- GERADO:CONFIG:INICIO --> e <!-- GERADO:CONFIG:FIM -->
em docs/usuario/ai_settings_pro_guide.md.
"""
from __future__ import annotations

import argparse
import ast
import sys
from pathlib import Path

RAIZ = Path(__file__).resolve().parent.parent
FONTE = RAIZ / "src" / "services" / "settings_registry.py"
ALVO = RAIZ / "docs" / "usuario" / "ai_settings_pro_guide.md"
INICIO = "<!-- GERADO:CONFIG:INICIO -->"
FIM = "<!-- GERADO:CONFIG:FIM -->"


def _valor(no: ast.AST):
    try:
        return ast.literal_eval(no)
    except Exception:
        return ast.unparse(no)


def _lista_atribuida(arvore: ast.Module, nome: str) -> list:
    for no in arvore.body:
        alvo = None
        if isinstance(no, ast.Assign) and len(no.targets) == 1 and isinstance(no.targets[0], ast.Name):
            alvo, valor = no.targets[0].id, no.value
        elif isinstance(no, ast.AnnAssign) and isinstance(no.target, ast.Name):
            alvo, valor = no.target.id, no.value
        if alvo == nome and isinstance(valor, ast.List):
            itens = []
            for el in valor.elts:
                if isinstance(el, ast.Dict):
                    itens.append({
                        _valor(k): _valor(v)
                        for k, v in zip(el.keys, el.values) if k is not None
                    })
            return itens
    raise SystemExit(f"{nome} não encontrado em {FONTE}")


def _celula(texto) -> str:
    s = "" if texto is None else str(texto)
    return " ".join(s.split()).replace("|", "\\|")


def _fmt_default(entrada: dict) -> str:
    if entrada.get("type") == "secret":
        return "(segredo)"
    d = entrada.get("default")
    if isinstance(d, bool):
        return "ligado" if d else "desligado"
    if d is None or d == "":
        return "(vazio)"
    return f"`{_celula(d)}`"


def _fmt_faixa(entrada: dict) -> str:
    partes = []
    if "min" in entrada or "max" in entrada:
        partes.append(f"{entrada.get('min', '…')} a {entrada.get('max', '…')}")
    enum = entrada.get("enum")
    if isinstance(enum, (list, tuple)) and enum:
        partes.append(", ".join(f"`{_celula(e)}`" for e in enum))
    return "<br>".join(partes)


def gerar_bloco() -> tuple[str, int]:
    arvore = ast.parse(FONTE.read_text(encoding="utf-8"))
    categorias = _lista_atribuida(arvore, "CATEGORIES")
    registro = _lista_atribuida(arvore, "SETTINGS_REGISTRY")
    rotulos = {c["id"]: c["label"] for c in categorias}

    linhas = [
        f"Gerado de `src/services/settings_registry.py` por `scripts/gerar_docs_configuracoes.py`: "
        f"{len(registro)} configurações. Não edite à mão. **Nível**: simples aparece sempre; pro só no "
        "Modo Profissional. **Escopo**: global vale para tudo; ambos aceita valor por projeto. "
        "**Reprocessa**: a mudança só afeta análises novas.",
        "",
    ]
    ordem = [c["id"] for c in categorias] + sorted(
        {e.get("category") for e in registro} - {c["id"] for c in categorias}
    )
    for cat in ordem:
        entradas = [e for e in registro if e.get("category") == cat]
        if not entradas:
            continue
        linhas += [
            f"#### {rotulos.get(cat, cat)} (`{cat}`)",
            "",
            "| Chave | Nome no painel | Padrão | Faixa / opções | Nível | Escopo | Reprocessa | O que faz |",
            "| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |",
        ]
        for e in entradas:
            linhas.append(
                "| `{k}` | {lab} | {d} | {f} | {n} | {s} | {r} | {h} |".format(
                    k=e.get("key"),
                    lab=_celula(e.get("label")),
                    d=_fmt_default(e),
                    f=_fmt_faixa(e),
                    n=_celula(e.get("level", "")),
                    s=_celula(e.get("scope", "")),
                    r="sim" if e.get("requires_reprocess") else "",
                    h=_celula(e.get("help")),
                )
            )
        linhas.append("")
    return "\n".join(linhas), len(registro)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--check", action="store_true", help="não grava; código 1 se estiver desatualizado")
    args = ap.parse_args()
    bloco, total = gerar_bloco()
    texto = ALVO.read_text(encoding="utf-8")
    eol = "\r\n" if "\r\n" in texto else "\n"
    texto_lf = texto.replace("\r\n", "\n")
    i, f = texto_lf.find(INICIO), texto_lf.find(FIM)
    if i < 0 or f < i:
        print(f"ERRO: {ALVO.relative_to(RAIZ)}: marcadores ausentes", file=sys.stderr)
        return 1
    novo = texto_lf[: i + len(INICIO)] + "\n\n" + bloco.strip() + "\n\n" + texto_lf[f:]
    if novo == texto_lf:
        print(f"OK: {total} configurações, em dia.")
        return 0
    if args.check:
        print(f"ERRO: {ALVO.relative_to(RAIZ)}: desatualizado (rode: python scripts/gerar_docs_configuracoes.py)",
              file=sys.stderr)
        return 1
    ALVO.write_bytes(novo.replace("\n", eol).encode("utf-8"))
    print(f"+ {ALVO.relative_to(RAIZ)}: {total} configurações.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
