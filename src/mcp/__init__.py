"""Servidor MCP Streamable HTTP e utilitários de segurança do CapIAu-Talho."""
from __future__ import annotations

from typing import Any

__all__ = [
    "MCP_SERVER",
    "MCPDispatchResult",
    "MCPStreamableHTTPServer",
]


def __getattr__(name: str) -> Any:
    if name in __all__:
        from src.mcp import server as _server

        return getattr(_server, name)
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
