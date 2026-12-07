# Local Assistant Architecture Guide

This project extends the DIIAI-19 AgentScope assistant into a fully local, privacy-friendly Q&A system using Ollama, ChromaDB, and the Model Context Protocol (MCP).

## Components

1. **Ollama LLM (`OLLAMA_CHAT_MODEL`)**: Runs tool-capable chat inference locally at `http://localhost:11434` by default (for example, `llama3.2` or `qwen2.5`).
2. **RAG Pipeline (`nomic-embed-text` + ChromaDB)**:
   - Loads `.md` and `.txt` files from the `docs/` folder.
   - Splits text into overlapping character chunks (default: 500 characters with 100-character overlap) so context is preserved across chunk boundaries.
   - Generates embeddings via Ollama's `nomic-embed-text` model and stores them in a local persistent ChromaDB directory (`.chroma_db/`).
   - Retrieves top-k matching chunks along with their source filenames so every grounded answer can cite where the information came from.
3. **MCP Integration (`mcp` SDK + AgentScope `MCPClient`)**:
   - Connects to a local stdio MCP server (or an external stdio/HTTP MCP server configured via `.env`).
   - Registers all discovered MCP tools into the AgentScope `Toolkit` so the agent can invoke tools dynamically during reasoning.
   - Cleanly shuts down MCP client sessions on exit.
