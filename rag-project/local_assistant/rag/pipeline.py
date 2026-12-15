"""Document loading, overlapping chunking, Ollama embedding, and ChromaDB retrieval."""

from __future__ import annotations

from dataclasses import dataclass
import logging
from pathlib import Path
import time
from typing import Iterable

import chromadb
import ollama

from .loader import SUPPORTED_EXTENSIONS, read_document_text

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class Document:
    """A loaded source document with its filename and text content."""

    source: str
    content: str


@dataclass(frozen=True)
class Chunk:
    """A text chunk derived from a source document."""

    chunk_id: str
    source: str
    chunk_index: int
    text: str


@dataclass(frozen=True)
class RetrievedChunk:
    """A retrieved chunk returned by vector similarity search."""

    source: str
    chunk_index: int
    text: str
    distance: float


def load_documents(
    docs_dir: Path,
    extensions: Iterable[str] = SUPPORTED_EXTENSIONS,
) -> list[Document]:
    """Load all supported text, Markdown, and PDF files from ``docs_dir``."""
    if not docs_dir.exists():
        raise FileNotFoundError(f"Documents directory not found: {docs_dir}")

    allowed = {ext.lower() for ext in extensions}
    documents: list[Document] = []
    for path in sorted(docs_dir.rglob("*"), key=lambda p: p.stat().st_size if p.is_file() else 0):
        if not path.is_file() or path.suffix.lower() not in allowed:
            continue
        content = read_document_text(path)
        if not content:
            continue
        source = path.relative_to(docs_dir).as_posix()
        documents.append(Document(source=source, content=content))
    return documents


def chunk_text(
    text: str,
    chunk_size: int = 500,
    chunk_overlap: int = 100,
) -> list[str]:
    """Split text into overlapping chunks, preferring whitespace boundaries."""
    if chunk_size <= 0:
        raise ValueError("chunk_size must be positive.")
    if chunk_overlap < 0 or chunk_overlap >= chunk_size:
        raise ValueError("chunk_overlap must be >= 0 and < chunk_size.")

    cleaned = text.strip()
    if not cleaned:
        return []
    if len(cleaned) <= chunk_size:
        return [cleaned]

    chunks: list[str] = []
    start = 0
    step_floor = max(1, chunk_size - chunk_overlap)
    length = len(cleaned)

    while start < length:
        end = min(start + chunk_size, length)
        if end < length:
            # Prefer breaking on a newline or space in the second half of the window.
            split_at = max(
                cleaned.rfind("\n", start + chunk_size // 2, end),
                cleaned.rfind(" ", start + chunk_size // 2, end),
            )
            if split_at > start:
                end = split_at

        piece = cleaned[start:end].strip()
        if piece:
            chunks.append(piece)

        if end >= length:
            break
        next_start = max(start + step_floor, end - chunk_overlap)
        start = next_start

    return chunks


def chunk_documents(
    documents: list[Document],
    chunk_size: int = 500,
    chunk_overlap: int = 100,
) -> list[Chunk]:
    """Convert documents into indexed chunks preserving source filenames."""
    all_chunks: list[Chunk] = []
    for doc in documents:
        pieces = chunk_text(
            doc.content,
            chunk_size=chunk_size,
            chunk_overlap=chunk_overlap,
        )
        for idx, piece in enumerate(pieces):
            all_chunks.append(
                Chunk(
                    chunk_id=f"{doc.source}::chunk_{idx}",
                    source=doc.source,
                    chunk_index=idx,
                    text=piece,
                ),
            )
    return all_chunks


class OllamaEmbedder:
    """Wrapper around Ollama's embeddings endpoint."""

    def __init__(self, base_url: str, model: str = "nomic-embed-text") -> None:
        self.base_url = base_url
        self.model = model
        self._client = ollama.Client(host=base_url)

    def embed_texts(self, texts: list[str], batch_size: int = 16) -> list[list[float]]:
        """Generate dense vector embeddings for texts in safe batches."""
        if not texts:
            return []
        vectors: list[list[float]] = []
        for start in range(0, len(texts), batch_size):
            batch = texts[start : start + batch_size]
            logger.debug("Embedding batch %d..%d of %d", start + 1, start + len(batch), len(texts))
            response = self._client.embed(model=self.model, input=batch)
            vectors.extend(list(vector) for vector in response.embeddings)
        return vectors


class LocalVectorStore:
    """Persistent ChromaDB collection storing chunk text and source metadata."""

    def __init__(
        self,
        persist_dir: Path,
        collection_name: str = "local_docs",
    ) -> None:
        self.persist_dir = Path(persist_dir)
        self.persist_dir.mkdir(parents=True, exist_ok=True)
        self.collection_name = collection_name
        self._client = chromadb.PersistentClient(path=str(self.persist_dir))
        self._collection = self._client.get_or_create_collection(
            name=collection_name,
        )

    def count(self) -> int:
        """Return the number of indexed chunks in the store."""
        return self._collection.count()

    def reset(self) -> None:
        """Clear and recreate the collection before a full re-index."""
        self._client.delete_collection(name=self.collection_name)
        self._collection = self._client.get_or_create_collection(
            name=self.collection_name,
        )

    def upsert_chunks(
        self,
        chunks: list[Chunk],
        embeddings: list[list[float]],
    ) -> None:
        """Insert or update chunks with precomputed embeddings and source metadata."""
        if not chunks:
            return
        if len(chunks) != len(embeddings):
            raise ValueError("chunks and embeddings must have the same length.")

        self._collection.upsert(
            ids=[chunk.chunk_id for chunk in chunks],
            documents=[chunk.text for chunk in chunks],
            embeddings=embeddings,
            metadatas=[
                {"source": chunk.source, "chunk_index": chunk.chunk_index}
                for chunk in chunks
            ],
        )

    def delete_source(self, source: str) -> None:
        """Remove every indexed chunk belonging to one relative document path."""
        self._collection.delete(where={"source": source})

    def query(
        self,
        query_embedding: list[float],
        top_k: int = 3,
    ) -> list[RetrievedChunk]:
        """Return the top-k most similar chunks with source filenames."""
        total = self.count()
        if total == 0:
            return []

        n_results = min(max(1, top_k), total)
        raw = self._collection.query(
            query_embeddings=[query_embedding],
            n_results=n_results,
            include=["documents", "metadatas", "distances"],
        )

        docs = raw.get("documents", [[]])[0]
        metas = raw.get("metadatas", [[]])[0]
        distances = raw.get("distances", [[]])[0]

        results: list[RetrievedChunk] = []
        for text, meta, dist in zip(docs, metas, distances):
            source = str(meta.get("source", "unknown")) if meta else "unknown"
            chunk_index = int(meta.get("chunk_index", 0)) if meta else 0
            results.append(
                RetrievedChunk(
                    source=source,
                    chunk_index=chunk_index,
                    text=text,
                    distance=float(dist),
                ),
            )
        return results


class RAGPipeline:
    """End-to-end local RAG indexing and retrieval pipeline."""

    def __init__(
        self,
        docs_dir: Path,
        persist_dir: Path,
        ollama_base_url: str = "http://localhost:11434",
        embed_model: str = "nomic-embed-text",
        chunk_size: int = 500,
        chunk_overlap: int = 100,
        collection_name: str = "local_docs",
    ) -> None:
        self.docs_dir = Path(docs_dir)
        self.chunk_size = chunk_size
        self.chunk_overlap = chunk_overlap
        self.embedder = OllamaEmbedder(
            base_url=ollama_base_url,
            model=embed_model,
        )
        self.store = LocalVectorStore(
            persist_dir=persist_dir,
            collection_name=collection_name,
        )

    def index_documents(self, reset: bool = False, batch_size: int = 16) -> int:
        """Load, chunk, embed, and store documents incrementally; returns indexed chunk count."""
        t0 = time.perf_counter()
        logger.info("Indexing started (reset=%s, docs_dir=%s)", reset, self.docs_dir)
        documents = load_documents(self.docs_dir)
        chunks = chunk_documents(
            documents,
            chunk_size=self.chunk_size,
            chunk_overlap=self.chunk_overlap,
        )
        if reset:
            self.store.reset()
        if not chunks:
            logger.info("Indexing finished: 0 chunks (0 files)")
            return 0

        existing_ids: set[str] = set()
        if not reset and self.store.count() > 0:
            existing_ids = set(self.store._collection.get(include=[])["ids"])

        pending = [ch for ch in chunks if ch.chunk_id not in existing_ids]
        for start in range(0, len(pending), batch_size):
            batch = pending[start : start + batch_size]
            embeddings = self.embedder.embed_texts([ch.text for ch in batch], batch_size=batch_size)
            self.store.upsert_chunks(batch, embeddings)
        total = self.store.count()
        logger.info(
            "Indexing finished: files=%d chunks_created=%d upserted=%d total_in_store=%d elapsed_ms=%d",
            len(documents),
            len(chunks),
            len(pending),
            total,
            round((time.perf_counter() - t0) * 1000),
        )
        return total

    def index_file(self, path: Path, batch_size: int = 32) -> int:
        """Index or update a single document file without re-embedding other files."""
        content = read_document_text(path)
        if not content:
            return self.store.count()
        source = path.resolve().relative_to(self.docs_dir.resolve()).as_posix()
        chunks = chunk_documents(
            [Document(source=source, content=content)],
            chunk_size=self.chunk_size,
            chunk_overlap=self.chunk_overlap,
        )
        for start in range(0, len(chunks), batch_size):
            batch = chunks[start : start + batch_size]
            embeddings = self.embedder.embed_texts([ch.text for ch in batch], batch_size=batch_size)
            self.store.upsert_chunks(batch, embeddings)
        return self.store.count()

    def ensure_indexed(self, reindex: bool = False) -> int:
        """Index documents if the vector store is empty or ``reindex`` is True."""
        if reindex or self.store.count() == 0:
            return self.index_documents(reset=reindex)
        return self.store.count()

    def retrieve(self, query: str, top_k: int = 3) -> list[RetrievedChunk]:
        """Embed ``query`` and return top-k matching chunks with source filenames."""
        if not query.strip():
            return []
        t0 = time.perf_counter()
        query_vector = self.embedder.embed_texts([query])[0]
        results = self.store.query(query_embedding=query_vector, top_k=top_k)
        logger.info(
            "Retrieved top_k=%d returned=%d distances=%s elapsed_ms=%d",
            top_k,
            len(results),
            [round(c.distance, 4) for c in results],
            round((time.perf_counter() - t0) * 1000),
        )
        return results


def format_context(chunks: list[RetrievedChunk]) -> str:
    """Format retrieved chunks with explicit source filenames for grounded prompts."""
    if not chunks:
        return "No relevant local document excerpts were found."

    sections: list[str] = []
    for idx, chunk in enumerate(chunks, start=1):
        sections.append(
            f"[{idx}] Source: {chunk.source} (chunk {chunk.chunk_index})\n{chunk.text}",
        )
    return "\n\n".join(sections)
