"""Local RAG pipeline powered by Ollama embeddings and ChromaDB."""

from .pipeline import (
    Chunk,
    Document,
    LocalVectorStore,
    OllamaEmbedder,
    RAGPipeline,
    RetrievedChunk,
    chunk_documents,
    chunk_text,
    format_context,
    load_documents,
)

__all__ = [
    "Chunk",
    "Document",
    "LocalVectorStore",
    "OllamaEmbedder",
    "RAGPipeline",
    "RetrievedChunk",
    "chunk_documents",
    "chunk_text",
    "format_context",
    "load_documents",
]
