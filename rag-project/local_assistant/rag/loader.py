"""Document loading helpers with full-fidelity PDF and image extraction.

Extraction strategy:
- PDF: pymupdf text layer page-by-page + per-page image OCR (Tesseract if available)
- Images (.png/.jpg/.jpeg/.webp): direct OCR via pytesseract, falls back to placeholder
- Text/Markdown: plain UTF-8 read
"""

from __future__ import annotations

import logging
from pathlib import Path

logger = logging.getLogger(__name__)

SUPPORTED_EXTENSIONS = {".txt", ".md", ".pdf", ".png", ".jpg", ".jpeg", ".webp"}
IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp"}


# ---------------------------------------------------------------------------
# Optional OCR support — gracefully absent if Tesseract is not installed
# ---------------------------------------------------------------------------
def _try_ocr_image(pix) -> str | None:  # type: ignore[no-untyped-def]
    """Run pytesseract on a pymupdf Pixmap; returns None if unavailable."""
    try:
        import pytesseract  # noqa: PLC0415
        from PIL import Image  # noqa: PLC0415
        import io  # noqa: PLC0415

        img_bytes = pix.tobytes("png")
        img = Image.open(io.BytesIO(img_bytes))
        text = pytesseract.image_to_string(img).strip()
        return text if text else None
    except Exception:  # noqa: BLE001
        return None


def _try_ocr_image_path(path: Path) -> str | None:
    """Run pytesseract directly on an image file path."""
    try:
        import pytesseract  # noqa: PLC0415
        from PIL import Image  # noqa: PLC0415

        img = Image.open(str(path))
        text = pytesseract.image_to_string(img).strip()
        return text if text else None
    except Exception:  # noqa: BLE001
        return None


# ---------------------------------------------------------------------------
# Image extraction
# ---------------------------------------------------------------------------
def extract_image_text(path: Path) -> str:
    """
    Extract text from a standalone image file via OCR.

    If Tesseract is not installed, returns a descriptive placeholder so the
    RAG pipeline still knows the image file exists and what it is named.
    """
    ocr_text = _try_ocr_image_path(path)
    if ocr_text:
        return f"[Image file: {path.name}]\n\n{ocr_text}"
    return (
        f"[Image file: {path.name}]\n"
        "[No text could be extracted — install Tesseract for OCR on image files. "
        "See: https://github.com/UB-Mannheim/tesseract/wiki]"
    )


# ---------------------------------------------------------------------------
# PDF extraction with pymupdf
# ---------------------------------------------------------------------------
def extract_pdf_text(path: Path) -> str:
    """
    Extract rich text from a PDF using pymupdf.

    - Extracts native text layer, preserves page structure.
    - For each page, extracts embedded images and attempts OCR.
    - Falls back to pypdf if pymupdf is unavailable.
    """
    try:
        import pymupdf  # noqa: PLC0415
    except ImportError:
        logger.warning("pymupdf not installed — falling back to pypdf for '%s'.", path.name)
        return _extract_pdf_pypdf(path)

    try:
        doc = pymupdf.open(str(path))
    except Exception as exc:
        logger.warning("pymupdf failed to open '%s': %s — falling back to pypdf.", path.name, exc)
        return _extract_pdf_pypdf(path)

    page_sections: list[str] = []
    ocr_sections: list[str] = []

    for page_num, page in enumerate(doc, start=1):
        try:
            text = page.get_text("text").strip()
            if text:
                page_sections.append(f"### Page {page_num}\n\n{text}")
        except Exception:  # noqa: BLE001
            pass

        try:
            image_list = page.get_images(full=False)
            for img_index, img_info in enumerate(image_list, start=1):
                xref = img_info[0]
                try:
                    pix = pymupdf.Pixmap(doc, xref)
                    if pix.n > 4 or pix.alpha:
                        pix = pymupdf.Pixmap(pymupdf.csRGB, pix)
                    ocr_text = _try_ocr_image(pix)
                    if ocr_text:
                        ocr_sections.append(
                            f"**[Image {img_index}, Page {page_num} — OCR]**\n\n{ocr_text}"
                        )
                    else:
                        ocr_sections.append(
                            f"*[Image {img_index} on page {page_num} — "
                            "install Tesseract for OCR text extraction]*"
                        )
                except Exception as exc:  # noqa: BLE001
                    logger.debug(
                        "Could not extract image xref=%d page=%d in '%s': %s",
                        xref, page_num, path.name, exc,
                    )
        except Exception:  # noqa: BLE001
            pass

    doc.close()

    if not page_sections:
        logger.warning("PDF '%s' produced no extractable text.", path.name)
        return _extract_pdf_pypdf(path)

    result = "\n\n".join(page_sections)
    if ocr_sections:
        result += "\n\n---\n\n## Extracted Image Content\n\n" + "\n\n".join(ocr_sections)
    return result


def _extract_pdf_pypdf(path: Path) -> str:
    """Fallback: extract embedded text page-by-page using pypdf."""
    try:
        from pypdf import PdfReader  # noqa: PLC0415
    except ImportError:
        return f"[Could not read PDF '{path.name}': no PDF library available]"

    reader = PdfReader(str(path))
    pages: list[str] = []
    for page_num, page in enumerate(reader.pages, start=1):
        text = (page.extract_text() or "").strip()
        if text:
            pages.append(f"### Page {page_num}\n\n{text}")

    if not pages:
        logger.warning("PDF '%s' has no extractable text.", path.name)
        return ""
    return "\n\n".join(pages)


# ---------------------------------------------------------------------------
# Public entry point
# ---------------------------------------------------------------------------
def read_document_text(path: Path) -> str:
    """Read text from .txt/.md, extract from .pdf, or OCR from image files."""
    suffix = path.suffix.lower()
    if suffix == ".pdf":
        return extract_pdf_text(path)
    if suffix in IMAGE_EXTENSIONS:
        return extract_image_text(path)
    return path.read_text(encoding="utf-8", errors="replace").strip()


from __future__ import annotations

import logging
from pathlib import Path

logger = logging.getLogger(__name__)

SUPPORTED_EXTENSIONS = {".txt", ".md", ".pdf"}


# ---------------------------------------------------------------------------
# Optional OCR support — gracefully absent if Tesseract is not installed
# ---------------------------------------------------------------------------
def _try_ocr_image(pix) -> str | None:  # type: ignore[no-untyped-def]
    """Run pytesseract on a pymupdf Pixmap; returns None if unavailable."""
    try:
        import pytesseract  # noqa: PLC0415
        from PIL import Image  # noqa: PLC0415
        import io  # noqa: PLC0415

        img_bytes = pix.tobytes("png")
        img = Image.open(io.BytesIO(img_bytes))
        text = pytesseract.image_to_string(img).strip()
        return text if text else None
    except Exception:  # noqa: BLE001
        return None


# ---------------------------------------------------------------------------
# PDF extraction with pymupdf
# ---------------------------------------------------------------------------
def extract_pdf_text(path: Path) -> str:
    """
    Extract rich text from a PDF using pymupdf.

    - Extracts native text layer, preserves page structure
    - For each page, extracts embedded images and attempts OCR
    - Falls back to ``pypdf`` if ``pymupdf`` is unavailable

    Returns a single string with page-delimited sections + OCR image content.
    """
    try:
        import pymupdf  # noqa: PLC0415
    except ImportError:
        logger.warning("pymupdf not installed — falling back to pypdf for '%s'.", path.name)
        return _extract_pdf_pypdf(path)

    try:
        doc = pymupdf.open(str(path))
    except Exception as exc:
        logger.warning("pymupdf failed to open '%s': %s — falling back to pypdf.", path.name, exc)
        return _extract_pdf_pypdf(path)

    page_sections: list[str] = []
    ocr_sections: list[str] = []

    for page_num, page in enumerate(doc, start=1):
        # Extract native text with Markdown formatting
        try:
            text = page.get_text("text").strip()
            if text:
                page_sections.append(f"### Page {page_num}\n\n{text}")
        except Exception:  # noqa: BLE001
            pass

        # Extract images for OCR
        try:
            image_list = page.get_images(full=False)
            for img_index, img_info in enumerate(image_list, start=1):
                xref = img_info[0]
                try:
                    pix = pymupdf.Pixmap(doc, xref)
                    # Convert CMYK / alpha to RGB for OCR
                    if pix.n > 4 or pix.alpha:
                        pix = pymupdf.Pixmap(pymupdf.csRGB, pix)

                    ocr_text = _try_ocr_image(pix)
                    if ocr_text:
                        ocr_sections.append(
                            f"**[Image {img_index}, Page {page_num} — OCR]**\n\n{ocr_text}"
                        )
                    else:
                        ocr_sections.append(
                            f"*[Image {img_index} on page {page_num} — install Tesseract for OCR]*"
                        )
                except Exception as exc:  # noqa: BLE001
                    logger.debug(
                        "Could not extract image xref=%d page=%d in '%s': %s",
                        xref, page_num, path.name, exc,
                    )
        except Exception:  # noqa: BLE001
            pass

    doc.close()

    if not page_sections:
        logger.warning("PDF '%s' produced no extractable text.", path.name)
        return _extract_pdf_pypdf(path)

    result = "\n\n".join(page_sections)
    if ocr_sections:
        result += "\n\n---\n\n## Extracted Image Content\n\n" + "\n\n".join(ocr_sections)

    return result


def _extract_pdf_pypdf(path: Path) -> str:
    """Fallback: extract embedded text page-by-page using pypdf."""
    try:
        from pypdf import PdfReader  # noqa: PLC0415
    except ImportError:
        return f"[Could not read PDF '{path.name}': no PDF library available]"

    reader = PdfReader(str(path))
    pages: list[str] = []
    for page_num, page in enumerate(reader.pages, start=1):
        text = (page.extract_text() or "").strip()
        if text:
            pages.append(f"### Page {page_num}\n\n{text}")

    if not pages:
        logger.warning(
            "PDF '%s' has no extractable text (may be scanned/image-only PDF).",
            path.name,
        )
        return ""
    return "\n\n".join(pages)


# ---------------------------------------------------------------------------
# Public entry point
# ---------------------------------------------------------------------------
def read_document_text(path: Path) -> str:
    """Read UTF-8 text from ``.txt`` / ``.md``, or extract rich text from ``.pdf``."""
    if path.suffix.lower() == ".pdf":
        return extract_pdf_text(path)
    return path.read_text(encoding="utf-8", errors="replace").strip()
