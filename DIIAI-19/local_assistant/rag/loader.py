"""Shared document loading helpers for text, Markdown, and PDF files."""

from __future__ import annotations

import logging
from pathlib import Path

from pypdf import PdfReader

logger = logging.getLogger(__name__)

SUPPORTED_EXTENSIONS = {".txt", ".md", ".pdf"}


def extract_pdf_text(path: Path) -> str:
    """Extract embedded text page-by-page from a PDF file."""
    reader = PdfReader(str(path))
    pages: list[str] = []
    for page_num, page in enumerate(reader.pages, start=1):
        text = (page.extract_text() or "").strip()
        if text:
            pages.append(f"[Page {page_num}]\n{text}")

    if not pages:
        logger.warning(
            "PDF '%s' has no extractable text (it may be a scanned/image-only PDF).",
            path.name,
        )
        return ""
    return "\n\n".join(pages)


def read_document_text(path: Path) -> str:
    """Read UTF-8 text from ``.txt``/``.md`` or extract text from ``.pdf``."""
    if path.suffix.lower() == ".pdf":
        return extract_pdf_text(path)
    return path.read_text(encoding="utf-8").strip()
