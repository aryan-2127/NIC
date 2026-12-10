"""Lightweight local MCP stdio server exposing workspace and utility tools."""

from __future__ import annotations

import ast
import logging
import operator
import os
import time
from datetime import datetime, timezone, timedelta
from pathlib import Path

from dotenv import load_dotenv
from mcp.server.mcpserver import MCPServer

from local_assistant.logging_config import setup_logging
from local_assistant.rag.loader import SUPPORTED_EXTENSIONS, read_document_text

logger = logging.getLogger(__name__)

BASE_DIR = Path(__file__).resolve().parents[2]
_ENV_PATH = BASE_DIR / ".env"
if _ENV_PATH.exists():
    load_dotenv(dotenv_path=_ENV_PATH)

_raw_docs_dir = Path(os.getenv("DOCS_DIR", "docs").strip() or "docs")
DOCS_DIR = _raw_docs_dir if _raw_docs_dir.is_absolute() else (BASE_DIR / _raw_docs_dir).resolve()

_BINARY_OPS = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
    ast.FloorDiv: operator.floordiv,
    ast.Mod: operator.mod,
    ast.Pow: operator.pow,
}
_UNARY_OPS = {
    ast.UAdd: operator.pos,
    ast.USub: operator.neg,
}

mcp_server = MCPServer(
    name="local-assistant-tools",
    instructions="Utility and workspace document tools for the local AgentScope assistant.",
)


def _eval_ast(node: ast.AST) -> float:
    """Safely evaluate simple arithmetic AST nodes."""
    if isinstance(node, ast.Expression):
        return _eval_ast(node.body)
    if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)):
        return float(node.value)
    if isinstance(node, ast.BinOp) and type(node.op) in _BINARY_OPS:
        left = _eval_ast(node.left)
        right = _eval_ast(node.right)
        return float(_BINARY_OPS[type(node.op)](left, right))
    if isinstance(node, ast.UnaryOp) and type(node.op) in _UNARY_OPS:
        return float(_UNARY_OPS[type(node.op)](_eval_ast(node.operand)))
    raise ValueError("Only basic arithmetic expressions are supported.")


@mcp_server.tool()
def list_docs() -> list[str]:
    """List available text, Markdown, and PDF documents in the local docs directory."""
    t0 = time.perf_counter()
    if not DOCS_DIR.exists():
        logger.info("MCP tool=list_docs status=ok count=0 elapsed_ms=%d", round((time.perf_counter() - t0) * 1000))
        return []
    docs = sorted(
        path.relative_to(DOCS_DIR).as_posix()
        for path in DOCS_DIR.rglob("*")
        if path.is_file() and path.suffix.lower() in SUPPORTED_EXTENSIONS
    )
    logger.info("MCP tool=list_docs status=ok count=%d elapsed_ms=%d", len(docs), round((time.perf_counter() - t0) * 1000))
    return docs


@mcp_server.tool()
def read_doc(filename: str) -> str:
    """Read the full text contents of a document inside the local docs directory."""
    t0 = time.perf_counter()
    logger.debug("MCP tool=read_doc args filename=%r", filename)
    target = (DOCS_DIR / filename).resolve()
    if DOCS_DIR not in target.parents:
        logger.warning("MCP tool=read_doc rejected path-traversal attempt: %r", filename)
        raise ValueError("Access denied: path escapes the docs directory.")
    if not target.is_file():
        logger.warning("MCP tool=read_doc status=not_found filename=%r", filename)
        raise FileNotFoundError(f"Document not found: {filename}")
    content = read_document_text(target)
    logger.info("MCP tool=read_doc status=ok chars=%d elapsed_ms=%d", len(content), round((time.perf_counter() - t0) * 1000))
    return content


_IST = timezone(timedelta(hours=5, minutes=30), name="IST")

@mcp_server.tool()
def get_current_datetime() -> str:
    """Return the current date and time in Indian Standard Time (IST, UTC+5:30)."""
    return datetime.now(_IST).isoformat(timespec="seconds")


@mcp_server.tool()
def calculate(expression: str) -> str:
    """Evaluate a basic arithmetic expression (e.g., '(12 + 8) * 3')."""
    tree = ast.parse(expression, mode="eval")
    result = _eval_ast(tree)
    if result.is_integer():
        return str(int(result))
    return str(result)


if __name__ == "__main__":
    setup_logging("mcp")
    logger.info("Starting MCP stdio server (docs_dir=%s)", DOCS_DIR)
    mcp_server.run(transport="stdio")
