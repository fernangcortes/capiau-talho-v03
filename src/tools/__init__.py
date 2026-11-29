"""Registro único Pydantic de ferramentas do CapIAu-Talho (UI, Chat, REST, MCP e WebMCP)."""
from src.tools.handlers import ToolExecutionContext
from src.tools.registry import TOOL_REGISTRY, ToolRegistry, ToolSpec
from src.tools.webmcp_schemas import WEBMCP_TOOL_DEFINITIONS, export_webmcp_tool_specs

__all__ = [
    "TOOL_REGISTRY",
    "ToolExecutionContext",
    "ToolRegistry",
    "ToolSpec",
    "WEBMCP_TOOL_DEFINITIONS",
    "export_webmcp_tool_specs",
]
