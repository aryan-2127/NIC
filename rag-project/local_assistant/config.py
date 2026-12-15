"""Environment-driven configuration for the local Ollama + RAG + MCP assistant."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent


@dataclass(frozen=True)
class AssistantConfig:
    """Resolved runtime configuration loaded from ``.env`` and environment variables."""

    ollama_base_url: str
    ollama_chat_model: str
    ollama_embed_model: str
    docs_dir: Path
    chroma_persist_dir: Path
    chunk_size: int
    chunk_overlap: int
    top_k: int
    mcp_server_url: str | None
    mcp_server_command: str | None
    mcp_server_args: str | None
    log_level: str
    log_dir: Path
    log_max_bytes: int
    log_backup_count: int
    log_user_content: bool
    jwt_secret: str
    jwt_algorithm: str
    jwt_expire_minutes: int
    app_users: str


def _resolve_path(raw: str, base_dir: Path) -> Path:
    path = Path(raw)
    return path if path.is_absolute() else (base_dir / path).resolve()


def load_config(env_path: Path | None = None) -> AssistantConfig:
    """Load configuration from ``.env`` (if present) and environment variables."""
    target_env = env_path or (BASE_DIR / ".env")
    if target_env.exists():
        load_dotenv(dotenv_path=target_env)
    else:
        load_dotenv()

    return AssistantConfig(
        ollama_base_url=os.getenv("OLLAMA_BASE_URL", "http://localhost:11434").strip(),
        ollama_chat_model=os.getenv("OLLAMA_CHAT_MODEL", "qwen2.5:3b").strip(),
        ollama_embed_model=os.getenv("OLLAMA_EMBED_MODEL", "nomic-embed-text").strip(),
        docs_dir=_resolve_path(os.getenv("DOCS_DIR", "docs").strip(), BASE_DIR),
        chroma_persist_dir=_resolve_path(
            os.getenv("CHROMA_PERSIST_DIR", ".chroma_db").strip(),
            BASE_DIR,
        ),
        chunk_size=int(os.getenv("RAG_CHUNK_SIZE", "500")),
        chunk_overlap=int(os.getenv("RAG_CHUNK_OVERLAP", "100")),
        top_k=int(os.getenv("RAG_TOP_K", "3")),
        mcp_server_url=os.getenv("MCP_SERVER_URL", "").strip() or None,
        mcp_server_command=os.getenv("MCP_SERVER_COMMAND", "").strip() or None,
        mcp_server_args=os.getenv("MCP_SERVER_ARGS", "").strip() or None,
        log_level=os.getenv("LOG_LEVEL", "INFO").strip().upper() or "INFO",
        log_dir=_resolve_path(os.getenv("LOG_DIR", "logs").strip() or "logs", BASE_DIR),
        log_max_bytes=int(os.getenv("LOG_MAX_BYTES", "5242880")),
        log_backup_count=int(os.getenv("LOG_BACKUP_COUNT", "5")),
        log_user_content=os.getenv("LOG_USER_CONTENT", "false").strip().lower() in {"1", "true", "yes", "on"},
        jwt_secret=os.getenv("JWT_SECRET", "").strip(),
        jwt_algorithm=os.getenv("JWT_ALGORITHM", "HS256").strip() or "HS256",
        jwt_expire_minutes=max(1, int(os.getenv("JWT_EXPIRE_MINUTES", "60"))),
        app_users=os.getenv("APP_USERS", "").strip(),
    )
