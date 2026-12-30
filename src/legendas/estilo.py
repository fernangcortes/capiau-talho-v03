"""Motor único de regras de estilo de legendas (Python <-> JS 100% paritário).

Fonte de verdade: ``src/legendas/regras_estilo.json``.
"""
from __future__ import annotations

import copy
import json
import re
from collections.abc import Mapping
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

CAMINHO_REGRAS_PADRAO: Path = Path(__file__).resolve().parent / "regras_estilo.json"

_CACHE_PADRAO: Optional[List[Dict[str, Any]]] = None


def carregar_regras_padrao() -> List[Dict[str, Any]]:
    """Carrega a lista padrão de regras de ``regras_estilo.json``."""
    global _CACHE_PADRAO
    if _CACHE_PADRAO is None:
        raw = json.loads(CAMINHO_REGRAS_PADRAO.read_text(encoding="utf-8"))
        if not isinstance(raw, list):
            raise ValueError("regras_estilo.json deve conter uma lista de regras.")
        _CACHE_PADRAO = [dict(item) for item in raw if isinstance(item, dict)]
    return copy.deepcopy(_CACHE_PADRAO)


def _ler_chave_settings(settings: Any, chave: str, padrao: Any = None) -> Any:
    if settings is None:
        return padrao
    if isinstance(settings, Mapping):
        val = settings.get(chave, padrao)
    elif hasattr(settings, "get"):
        try:
            val = settings.get(chave)
        except KeyError:
            val = padrao
    else:
        val = padrao

    if isinstance(val, str):
        txt = val.strip()
        if not txt:
            return padrao
        try:
            return json.loads(txt)
        except Exception:
            return padrao
    return val if val is not None else padrao


def _normalizar_conjunto_ids(valor: Any) -> set[str]:
    if isinstance(valor, (list, tuple, set)):
        return {str(v).strip() for v in valor if str(v).strip()}
    return set()


def carregar_regras_estilo(
    project_id: Optional[int] = None,
    settings: Optional[Dict[str, Any]] = None,
) -> List[Dict[str, Any]]:
    """Carrega regras de estilo aplicando overrides de configurações do projeto/global.

    Chaves lidas em ``settings``:
    - ``legendas.regras_estilo_desativadas``: lista de IDs a desativar.
    - ``legendas.regras_estilo_ativadas``: lista de IDs a ativar.
    - ``legendas.regras_estilo_extras``: lista de regras extras (dicts no mesmo formato).
    """
    resolved_settings: Any = settings
    if resolved_settings is None and project_id is not None:
        try:
            from src.services.settings_service import SettingsService

            resolved_settings = SettingsService.get_settings(project_id)
        except Exception:
            resolved_settings = None

    desativadas = _normalizar_conjunto_ids(
        _ler_chave_settings(resolved_settings, "legendas.regras_estilo_desativadas", [])
    )
    ativadas = _normalizar_conjunto_ids(
        _ler_chave_settings(resolved_settings, "legendas.regras_estilo_ativadas", [])
    )
    extras_raw = _ler_chave_settings(resolved_settings, "legendas.regras_estilo_extras", [])
    extras = extras_raw if isinstance(extras_raw, list) else []

    resultado: List[Dict[str, Any]] = []
    for base in carregar_regras_padrao():
        regra = dict(base)
        rid = str(regra.get("id") or "")
        ativo = bool(regra.get("ativo_padrao", True))
        if rid in ativadas:
            ativo = True
        if rid in desativadas:
            ativo = False
        regra["ativo"] = ativo
        resultado.append(regra)

    for idx, item in enumerate(extras):
        if not isinstance(item, dict) or not item.get("de"):
            continue
        regra = dict(item)
        rid = str(regra.get("id") or f"extra_{idx + 1}")
        regra["id"] = rid
        regra.setdefault("escopo", "cue")
        regra.setdefault("nivel", "automatica")
        regra.setdefault("flags", "gu")
        regra.setdefault("para", "")
        ativo = bool(regra.get("ativo", regra.get("ativo_padrao", True)))
        if rid in ativadas:
            ativo = True
        if rid in desativadas:
            ativo = False
        regra["ativo"] = ativo
        resultado.append(regra)

    return resultado


def _compilar_regex_js(padrao: str, flags_js: str) -> Tuple[Optional[re.Pattern[str]], int]:
    """Compila regex com flags JS (``g``, ``i``, ``m``, ``s``, ``u``) e retorna ``(pattern, count)``."""
    flags_str = str(flags_js or "")
    py_flags = re.UNICODE
    if "i" in flags_str:
        py_flags |= re.IGNORECASE
    if "m" in flags_str:
        py_flags |= re.MULTILINE
    if "s" in flags_str:
        py_flags |= re.DOTALL
    count = 0 if "g" in flags_str else 1
    try:
        return re.compile(str(padrao), py_flags), count
    except re.error:
        return None, count


def _traduzir_substituicao_js(para: str) -> str:
    """Traduz sintaxe de substituição JS (``$1..$9``, ``$&``, ``$$``) para ``re.sub`` do Python."""
    s = str(para or "")
    out: List[str] = []
    i = 0
    n = len(s)
    while i < n:
        ch = s[i]
        if ch == "\\":
            out.append("\\\\")
            i += 1
        elif ch == "$" and i + 1 < n:
            nxt = s[i + 1]
            if nxt == "$":
                out.append("$")
                i += 2
            elif nxt == "&":
                out.append(r"\g<0>")
                i += 2
            elif "1" <= nxt <= "9":
                out.append(rf"\g<{nxt}>")
                i += 2
            else:
                out.append("$")
                i += 1
        else:
            out.append(ch)
            i += 1
    return "".join(out)


def aplicar_estilo_legenda(
    texto: str,
    regras: Optional[Sequence[Dict[str, Any]]] = None,
    *,
    escopo: Optional[str] = None,
    somente_automaticas: bool = True,
) -> Tuple[str, List[Dict[str, Any]]]:
    """Aplica regras de estilo de legenda em ``texto`` e retorna ``(texto_final, aplicacoes)``.

    Cada item de ``aplicacoes`` tem o formato::

        {"id": str, "antes": str, "depois": str, "nivel": str}
    """
    atual = "" if texto is None else str(texto)
    if regras is None:
        lista_regras: Sequence[Dict[str, Any]] = carregar_regras_padrao()
    else:
        lista_regras = regras

    aplicacoes: List[Dict[str, Any]] = []
    for regra in lista_regras:
        if not isinstance(regra, dict):
            continue
        ativo = regra["ativo"] if "ativo" in regra else regra.get("ativo_padrao", True)
        if not ativo:
            continue
        nivel = str(regra.get("nivel") or "automatica")
        if somente_automaticas and nivel != "automatica":
            continue
        if escopo is not None:
            regra_escopo = str(regra.get("escopo") or "palavra")
            if regra_escopo != escopo:
                continue

        padrao = regra.get("de")
        if not padrao:
            continue
        if isinstance(padrao, re.Pattern):
            regex = padrao
            count = 0 if "g" in str(regra.get("flags", "g")) else 1
        else:
            regex, count = _compilar_regex_js(str(padrao), str(regra.get("flags", "")))
            if regex is None:
                continue

        repl = _traduzir_substituicao_js(str(regra.get("para", "")))
        try:
            novo = regex.sub(repl, atual, count=count)
        except re.error:
            continue

        if novo != atual:
            aplicacoes.append(
                {
                    "id": str(regra.get("id") or ""),
                    "antes": atual,
                    "depois": novo,
                    "nivel": nivel,
                }
            )
            atual = novo

    return atual, aplicacoes
