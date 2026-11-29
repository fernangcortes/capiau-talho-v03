"""Utilitários de segurança, sanitização JSON e contenção de saída para o servidor MCP."""
from __future__ import annotations

import math
import os
import re
from typing import Any, Optional

MAX_TOOL_OUTPUT_CHARS = 32000
_MIN_TOOL_OUTPUT_CHARS = 1000

# Dica anexada a todo corte: o agente sempre sabe que há mais e como pedir.
TRUNCATION_HINT = (
    "peça a próxima parte com os parâmetros de janela/paginação da ferramenta "
    "(offset/limit, start_time/end_time ou start_s/end_s)"
)


def get_max_tool_output_chars() -> int:
    """Limite de caracteres por resposta de tool MCP (`CAPIAU_MCP_MAX_OUTPUT_CHARS`, padrão 32000)."""
    raw = (os.getenv("CAPIAU_MCP_MAX_OUTPUT_CHARS") or "").strip()
    if not raw:
        return MAX_TOOL_OUTPUT_CHARS
    try:
        value = int(raw)
    except ValueError:
        return MAX_TOOL_OUTPUT_CHARS
    return value if value >= _MIN_TOOL_OUTPUT_CHARS else MAX_TOOL_OUTPUT_CHARS

_CONTROL_TOKEN_RE = re.compile(r"<\|([^|\r\n]{1,64})\|>")
_SYS_BLOCK_RE = re.compile(r"<<(/?)SYS>>")
_INST_BLOCK_RE = re.compile(r"\[(/?)INST\]")
_XML_ROLE_TAG_RE = re.compile(
    r"<(/?(?:system|instructions|developer|assistant|prompt|tool_call))>",
    re.IGNORECASE,
)
_LINE_ROLE_PREFIX_RE = re.compile(
    r"(?m)^([ \t]*)(SYSTEM|DEVELOPER|ASSISTANT|INSTRUCTION)\s*:"
)
_MARKDOWN_ROLE_HEADER_RE = re.compile(
    r"(?im)^([ \t]*#{1,4}[ \t]*(?:system|instruction|developer|assistant)[ \t]*:?)"
)


def sanitize_json_value(value: Any) -> Any:
    """Converte recursivamente floats NaN/Inf em None mantendo estruturas válidas em JSON."""
    if value is None or isinstance(value, (bool, int, str)):
        return value
    if isinstance(value, float):
        if math.isnan(value) or math.isinf(value):
            return None
        return value
    if isinstance(value, dict):
        return {
            (k if isinstance(k, str) else str(k)): sanitize_json_value(v)
            for k, v in value.items()
        }
    if isinstance(value, (list, tuple)):
        return [sanitize_json_value(item) for item in value]
    return str(value)


def neutralize_prompt_injection(text: str) -> str:
    """Neutraliza marcadores de controle/prompt injection sem destruir texto normal em PT-BR."""
    if text is None:
        return ""
    cleaned = str(text)
    cleaned = _CONTROL_TOKEN_RE.sub(r"[|\1|]", cleaned)
    cleaned = _SYS_BLOCK_RE.sub(r"[\1SYS]", cleaned)
    cleaned = _INST_BLOCK_RE.sub(r"(\1INST)", cleaned)
    cleaned = _XML_ROLE_TAG_RE.sub(r"[\1]", cleaned)
    cleaned = _LINE_ROLE_PREFIX_RE.sub(r"\1[\2]:", cleaned)
    cleaned = _MARKDOWN_ROLE_HEADER_RE.sub(r"[header-neutralizado] \1", cleaned)
    return cleaned


def sanitize_structured_data(value: Any) -> Any:
    """Aplica sanitização JSON (NaN/Inf -> None) e neutralização de injection em strings."""
    sanitized = sanitize_json_value(value)
    if isinstance(sanitized, str):
        return neutralize_prompt_injection(sanitized)
    if isinstance(sanitized, dict):
        return {
            neutralize_prompt_injection(k): sanitize_structured_data(v)
            for k, v in sanitized.items()
        }
    if isinstance(sanitized, list):
        return [sanitize_structured_data(item) for item in sanitized]
    return sanitized


def truncate_tool_output(text: str, max_chars: Optional[int] = None) -> str:
    """Trunca saídas longas de ferramentas com sufixo informativo respeitando max_chars.

    Sem `max_chars`, usa `get_max_tool_output_chars()` (configurável por ambiente).
    """
    if text is None:
        return ""
    raw = str(text)
    if max_chars is None:
        max_chars = get_max_tool_output_chars()
    if max_chars <= 0:
        return ""
    if len(raw) <= max_chars:
        return raw
    if max_chars <= 3:
        return raw[:max_chars]

    # Ajusta iterativamente porque o número de dígitos de `omitted` pode variar em 1 caractere.
    kept = max_chars
    for _ in range(3):
        omitted = len(raw) - kept
        suffix = f"\n... [truncado: {omitted} caracteres omitidos; limite={max_chars}; {TRUNCATION_HINT}]"
        if len(suffix) >= max_chars:
            return raw[: max_chars - 3] + "..."
        new_kept = max_chars - len(suffix)
        if new_kept == kept:
            return raw[:kept] + suffix
        kept = new_kept

    omitted = len(raw) - kept
    suffix = f"\n... [truncado: {omitted} caracteres omitidos; limite={max_chars}; {TRUNCATION_HINT}]"
    if len(suffix) >= max_chars:
        return raw[: max_chars - 3] + "..."
    return raw[: max_chars - len(suffix)] + suffix


def cp1252_safe(text: str) -> str:
    """Garante string segura para escrita em consoles Windows cp1252 sem UnicodeEncodeError."""
    if text is None:
        return ""
    return str(text).encode("cp1252", errors="replace").decode("cp1252")
