# DIIAI-19: Modular Local Assistant (AgentScope + Ollama + RAG + MCP)

A modular local Q&A assistant built with **AgentScope (`2.0.12`)**, **Ollama**, **ChromaDB**, and the **Model Context Protocol (`mcp`)**.

## Project Structure

- `assistant_agent.py` — Main CLI entry point wiring Ollama/Gemini, RAG grounding, and MCP tools into an AgentScope `Agent`.
- `local_assistant/config.py` — Loads Ollama, RAG, MCP, and optional Gemini settings from `.env`.
- `local_assistant/rag/` — Document loader (`docs/*.md`, `docs/*.txt`, `docs/*.pdf` with embedded text), overlapping text chunker, Ollama `nomic-embed-text` embedder, persistent ChromaDB store, and top-k retrieval with source filenames.
- `local_assistant/mcp/` — Bundled stdio MCP server (`server.py`: `list_docs`, `read_doc`, `get_current_datetime`, `calculate`) and `MCPSessionManager` (`client.py`) that registers tools into AgentScope's `Toolkit` and closes sessions cleanly on exit.
- `docs/` — Sample local documents (`local_rag_architecture.md`, `assignment_guidelines.txt`).

## Setup

1. **Create and activate a virtual environment** (from `ollama_mcp_rag/`):
   ```powershell
   python -m venv .venv
   .\.venv\Scripts\Activate.ps1
   pip install -r DIIAI-19\requirements.txt
   ```

2. **Pull local Ollama models** (ensure Ollama is running at `http://localhost:11434`):
   ```powershell
   ollama pull llama3.2
   ollama pull nomic-embed-text
   ```

3. **Configure environment variables**:
   Copy `DIIAI-19/.env.example` to `DIIAI-19/.env` and adjust model names, RAG parameters, or optional external MCP server settings as needed.

## Run

Run from `DIIAI-19/` (or pass the path from the repo root):

```powershell
cd DIIAI-19
..\.venv\Scripts\python.exe assistant_agent.py
```

### Useful Options
- Custom question:
  ```powershell
  ..\.venv\Scripts\python.exe assistant_agent.py --prompt "What chunk size and embedding model does this assistant use?"
  ```
- Interactive multi-turn mode:
  ```powershell
  ..\.venv\Scripts\python.exe assistant_agent.py --interactive
  ```
- Rebuild the local ChromaDB index after editing `docs/`:
  ```powershell
  ..\.venv\Scripts\python.exe assistant_agent.py --reindex
  ```
- Optional Gemini fallback (requires `GEMINI_API_KEY` in `.env`):
  ```powershell
  ..\.venv\Scripts\python.exe assistant_agent.py --provider gemini
  ```
