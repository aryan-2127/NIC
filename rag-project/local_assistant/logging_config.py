"""Centralized stdlib logging configuration with IST timestamps, request_id correlation, and rotation."""

from __future__ import annotations

import contextvars
import logging
import os
import sys
from datetime import datetime, timedelta, timezone
from logging.handlers import RotatingFileHandler
from pathlib import Path

from dotenv import load_dotenv

IST = timezone(timedelta(hours=5, minutes=30))
REQUEST_ID_VAR: contextvars.ContextVar[str] = contextvars.ContextVar("request_id", default="-")

_CONFIGURED_COMPONENTS: set[str] = set()
_BASE_DIR = Path(__file__).resolve().parent.parent


class RequestIdFilter(logging.Filter):
    """Injects the current ``request_id`` ContextVar into every log record."""

    def filter(self, record: logging.LogRecord) -> bool:
        if not hasattr(record, "request_id"):
            record.request_id = REQUEST_ID_VAR.get()
        return True


class ISTFormatter(logging.Formatter):
    """Formats timestamps as ISO-8601 in IST (UTC+05:30)."""

    def formatTime(self, record: logging.LogRecord, datefmt: str | None = None) -> str:
        dt = datetime.fromtimestamp(record.created, tz=IST)
        if datefmt:
            return dt.strftime(datefmt)
        return dt.isoformat(timespec="seconds")


def setup_logging(component: str) -> logging.Logger:
    """Configure root, component, and uvicorn logging idempotently."""
    if component in _CONFIGURED_COMPONENTS:
        return logging.getLogger(component)

    env_path = _BASE_DIR / ".env"
    if env_path.exists():
        load_dotenv(dotenv_path=env_path)

    level_name = os.getenv("LOG_LEVEL", "INFO").strip().upper() or "INFO"
    level = getattr(logging, level_name, logging.INFO)
    raw_log_dir = os.getenv("LOG_DIR", "logs").strip() or "logs"
    log_dir = Path(raw_log_dir)
    if not log_dir.is_absolute():
        log_dir = (_BASE_DIR / log_dir).resolve()

    max_bytes = int(os.getenv("LOG_MAX_BYTES", "5242880"))
    backup_count = int(os.getenv("LOG_BACKUP_COUNT", "5"))

    formatter = ISTFormatter(
        fmt="%(asctime)s %(levelname)-5s %(name)s [%(request_id)s] - %(message)s",
    )
    req_filter = RequestIdFilter()

    console_handler = logging.StreamHandler(sys.stderr)
    console_handler.setLevel(level)
    console_handler.setFormatter(formatter)
    console_handler.addFilter(req_filter)

    handlers: list[logging.Handler] = [console_handler]
    file_error: str | None = None

    try:
        log_dir.mkdir(parents=True, exist_ok=True)
        log_file = log_dir / f"{component}.log"
        file_handler = RotatingFileHandler(
            filename=log_file,
            maxBytes=max_bytes,
            backupCount=backup_count,
            encoding="utf-8",
        )
        file_handler.setLevel(level)
        file_handler.setFormatter(formatter)
        file_handler.addFilter(req_filter)
        handlers.append(file_handler)
    except Exception as exc:  # noqa: BLE001
        file_error = str(exc)

    root = logging.getLogger()
    root.setLevel(level)
    root.handlers.clear()
    for handler in handlers:
        root.addHandler(handler)

    for uv_name in ("uvicorn", "uvicorn.error", "uvicorn.access"):
        uv_logger = logging.getLogger(uv_name)
        uv_logger.handlers.clear()
        uv_logger.propagate = True

    for noisy in ("httpx", "httpcore", "chromadb.telemetry", "urllib3"):
        logging.getLogger(noisy).setLevel(logging.WARNING)

    _CONFIGURED_COMPONENTS.add(component)
    comp_logger = logging.getLogger(component)
    if file_error:
        comp_logger.warning("File logging disabled (%s); using stderr only.", file_error)
    return comp_logger
