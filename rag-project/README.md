# Local RAG Studio

A fully local, privacy-preserving question-answering system built on **AgentScope**, **Ollama**, **ChromaDB**, and the **Model Context Protocol (MCP)**. Every component runs on your own machine — no data leaves your system.

---

## Table of Contents

1. [What This Project Does](#1-what-this-project-does)
2. [System Architecture](#2-system-architecture)
3. [Project Structure](#3-project-structure)
4. [Prerequisites](#4-prerequisites)
5. [Installation & Setup](#5-installation--setup)
6. [Configuration Reference](#6-configuration-reference)
7. [Running the Project](#7-running-the-project)
8. [Web Interface — Feature Guide](#8-web-interface--feature-guide)
9. [RAG Pipeline — How It Works](#9-rag-pipeline--how-it-works)
10. [MCP Tools — How They Work](#10-mcp-tools--how-they-work)
11. [RAG vs MCP — When Each Is Used](#11-rag-vs-mcp--when-each-is-used)
12. [What the Toggles Do Internally](#12-what-the-toggles-do-internally)
13. [CLI Mode](#13-cli-mode)
14. [Adding New Documents](#14-adding-new-documents)
15. [Supported File Types](#15-supported-file-types)
16. [Troubleshooting](#16-troubleshooting)
17. [Frequently Asked Questions](#17-frequently-asked-questions)

---

## 1. What This Project Does

This system lets you upload your own documents (PDFs, Markdown, text files, images) and ask natural-language questions about them. The assistant retrieves the most relevant passages from your documents, injects that context into the prompt, and generates a grounded answer — with clickable citations showing exactly which file the information came from.

It also exposes a set of **MCP tools** (a standard protocol for AI tool use) that the agent can call during its reasoning loop to list documents, read a full document, perform arithmetic, or fetch the current date and time.

**Key properties:**
- Runs 100% locally using Ollama — no cloud API required
- All documents and vector embeddings stay on your machine
- Optional Google Gemini fallback for the chat model
- Full-featured browser UI with a live vector evidence inspector

---

## 2. System Architecture

### High-Level Data Flow

```
┌─────────────────────────────────────────────────────────────────────┐
│                        USER (Browser)                               │
│                  types a question, clicks Send                      │
└──────────────────────────────┬──────────────────────────────────────┘
                               │  POST /api/chat
                               ▼
┌─────────────────────────────────────────────────────────────────────┐
│                    web_app.py  (Starlette / Uvicorn)                │
│                                                                     │
│   1. Read use_rag, use_mcp, top_k flags from request                │
│   2. If use_rag → query ChromaDB, prepend context to prompt         │
│   3. If use_mcp → use full MCP toolkit; else minimal toolkit        │
│   4. Create AgentScope ReAct Agent                                  │
│   5. Agent runs up to 6 reasoning iterations (tool calls)           │
│   6. Return answer + sources + chunks + latency                     │
└───────┬──────────────────────────────────────────┬──────────────────┘
        │                                          │
        ▼                                          ▼
┌───────────────────┐                   ┌──────────────────────────┐
│   RAG Pipeline    │                   │     MCP Server (stdio)   │
│                   │                   │                          │
│  ChromaDB         │                   │  list_docs()             │
│  nomic-embed-text │                   │  read_doc(filename)      │
│  Chunk retrieval  │                   │  calculate(expression)   │
└───────────────────┘                   │  get_current_datetime()  │
        │                               └──────────────────────────┘
        │                                          │
        ▼                                          ▼
┌─────────────────────────────────────────────────────────────────────┐
│                     Ollama  (local LLM server)                      │
│                                                                     │
│   Chat model : llama3.2  (or any Ollama-compatible model)           │
│   Embed model: nomic-embed-text                                     │
└─────────────────────────────────────────────────────────────────────┘
```

### Component Responsibilities

| Component | File(s) | Responsibility |
|---|---|---|
| **Web Backend** | `web_app.py` | HTTP server, routes, request handling, agent orchestration |
| **CLI Entry Point** | `assistant_agent.py` | Terminal-based Q&A, same logic without the web layer |
| **RAG Pipeline** | `local_assistant/rag/pipeline.py` | Load → chunk → embed → store → retrieve |
| **Document Loader** | `local_assistant/rag/loader.py` | Extract text from PDF, MD, TXT, images (OCR) |
| **MCP Server** | `local_assistant/mcp/server.py` | Expose 4 tools over stdio transport |
| **MCP Client** | `local_assistant/mcp/client.py` | Connect to server, register tools with AgentScope |
| **Config** | `local_assistant/config.py` | Load all settings from `.env` |
| **Frontend** | `static/index.html`, `static/app.js`, `static/styles.css` | Browser UI |

---

## 3. Project Structure

```
rag-project/
│
├── web_app.py                      ← Starlette web server (main entry point for browser UI)
├── assistant_agent.py              ← CLI entry point
├── requirements.txt                ← Python dependencies
├── .env                            ← Your local config (not committed)
├── .env.example                    ← Config template
│
├── local_assistant/
│   ├── config.py                   ← Loads .env into a typed config object
│   ├── rag/
│   │   ├── pipeline.py             ← Full RAG pipeline (chunk, embed, store, retrieve)
│   │   └── loader.py               ← Text extraction (PDF, MD, TXT, images)
│   └── mcp/
│       ├── server.py               ← MCP stdio server with 4 registered tools
│       └── client.py               ← MCPSessionManager and toolkit registration
│
├── docs/                           ← Drop your documents here
│   ├── *.pdf
│   ├── *.md
│   ├── *.txt
│   └── ...
│
├── static/
│   ├── index.html                  ← Browser UI structure
│   ├── app.js                      ← All frontend logic
│   └── styles.css                  ← Styling
│
└── .chroma_db/                     ← Auto-created: persistent vector index
```

---

## 4. Prerequisites

You need the following installed on your machine **before** running the project.

### 4.1 Python

Python 3.11 or 3.13 recommended.

```bash
python --version
# Should print Python 3.11.x or 3.13.x
```

### 4.2 Ollama

Ollama runs both the chat model and the embedding model locally.

**Install:** https://ollama.com/download

After installing, pull the two required models:

```bash
ollama pull llama3.2          # Chat / reasoning model
ollama pull nomic-embed-text  # Embedding model for RAG
```

Verify Ollama is running:

```bash
ollama list
# Should show both models
```

### 4.3 Tesseract OCR (optional)

Required only if you want to extract text from image files (`.png`, `.jpg`, etc.) or from scanned PDFs (image-only PDFs with no text layer).

**Install:** https://github.com/UB-Mannheim/tesseract/wiki

After installing, verify:

```bash
tesseract --version
```

If Tesseract is not installed, the system still works — it simply cannot OCR images and will insert a placeholder note instead.

---

## 5. Installation & Setup

### Step 1 — Clone or navigate to the project

```bash
cd rag-project
```

### Step 2 — Create a virtual environment

```bash
python -m venv .venv

# Windows
.venv\Scripts\activate

# macOS / Linux
source .venv/bin/activate
```

### Step 3 — Install dependencies

```bash
pip install -r requirements.txt
```

### Step 4 — Configure environment

Copy the example config and edit it:

```bash
copy .env.example .env       # Windows
cp .env.example .env         # macOS / Linux
```

The defaults work out of the box for a standard Ollama installation. See the [Configuration Reference](#6-configuration-reference) if you need to change anything.

### Step 5 — Start Ollama

```bash
ollama serve
```

Leave this running in a separate terminal. If you just opened the Ollama desktop app, the server is already running.

### Step 6 — Add your documents

Place any `.pdf`, `.md`, `.txt`, `.png`, `.jpg`, `.jpeg`, or `.webp` files inside the `docs/` directory. The system ships with sample files there already.

---

## 6. Configuration Reference

All settings are read from `.env` at startup. None of these are required to change for a default local run.

| Variable | Default | Description |
|---|---|---|
| `LLM_PROVIDER` | `ollama` | Which LLM to use: `ollama` or `gemini` |
| `OLLAMA_BASE_URL` | `http://localhost:11434` | URL where Ollama is running |
| `OLLAMA_CHAT_MODEL` | `llama3.2` | Ollama model used for chat/reasoning |
| `OLLAMA_EMBED_MODEL` | `nomic-embed-text` | Ollama model used to generate embeddings |
| `DOCS_DIR` | `docs` | Directory scanned for documents |
| `CHROMA_PERSIST_DIR` | `.chroma_db` | Where ChromaDB stores its vector index on disk |
| `RAG_CHUNK_SIZE` | `500` | Maximum characters per text chunk |
| `RAG_CHUNK_OVERLAP` | `100` | Characters of overlap between consecutive chunks |
| `RAG_TOP_K` | `3` | Default number of chunks retrieved per query |
| `MCP_SERVER_URL` | _(empty)_ | Use an external HTTP MCP server instead of the bundled one |
| `MCP_SERVER_COMMAND` | _(empty)_ | Use an external stdio MCP server instead of the bundled one |
| `MCP_SERVER_ARGS` | _(empty)_ | Arguments for `MCP_SERVER_COMMAND` |
| `GEMINI_API_KEY` | _(empty)_ | Required only when `LLM_PROVIDER=gemini` |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | Gemini model name |

---

## 7. Running the Project

### Web UI (recommended)

```bash
python web_app.py
```

Then open your browser at: **http://127.0.0.1:8000**

The server will:
1. Connect to Ollama and verify it is reachable
2. Start the MCP server as a subprocess
3. If the vector store is empty and Ollama is available, index your documents in the background
4. Serve the web UI

### CLI Mode (single question)

```bash
python assistant_agent.py --prompt "What are the assignment guidelines?"
```

### CLI Mode (interactive session)

```bash
python assistant_agent.py --interactive
```

### CLI with extra options

```bash
# Force a full re-index before answering
python assistant_agent.py --reindex --prompt "Summarize all documents"

# Retrieve 5 chunks instead of the default 3
python assistant_agent.py --top-k 5 --prompt "Explain the RAG pipeline"

# Disable RAG (answer from LLM knowledge only)
python assistant_agent.py --no-rag --prompt "What is ChromaDB?"

# Disable MCP tools
python assistant_agent.py --no-mcp --prompt "List the docs"

# Use Gemini instead of Ollama (requires GEMINI_API_KEY in .env)
python assistant_agent.py --provider gemini --prompt "Summarize the architecture"
```

---

## 8. Web Interface — Feature Guide

```
┌────────────────────────────────────────────────────────────────────────────┐
│  TOPBAR                                                                    │
│  [Ollama  llama3.2]  [Docs (RAG) ●]  [Tools (MCP) ●]  [Top-K: 3]  [Evidence]│
└───────────────┬────────────────────────────────────────────┬───────────────┘
                │                                            │
  ┌─────────────▼──────────────┐           ┌────────────────▼──────────────┐
  │   LEFT SIDEBAR             │           │   MAIN CHAT                   │
  │                            │           │                               │
  │  • Ollama status pill      │           │  • Message bubbles            │
  │  • Vector Telemetry        │           │  • Source citation pills      │
  │    - Chunk count donut     │           │  • Provider / latency badge   │
  │    - Embedder model        │           │  • Starter prompt cards       │
  │    - Chunk size / overlap  │           │                               │
  │    - File type legend      │           └───────────────────────────────┘
  │                            │
  │  • Knowledge Base          │           ┌───────────────────────────────┐
  │    - File list             │           │   RIGHT PANEL (Evidence)      │
  │    - Upload button         │           │                               │
  │    - Re-index button       │           │  • Raw ChromaDB search box    │
  │                            │           │  • Retrieved chunk cards      │
  │  • Registered MCP & RAG    │           │  • Similarity score rings     │
  │    Tools (chip list)       │           │  • Source + chunk index       │
  └────────────────────────────┘           └───────────────────────────────┘
```

### Topbar Controls

| Control | What It Does |
|---|---|
| **Docs (RAG) toggle** | Enables/disables retrieval from ChromaDB for each query |
| **Tools (MCP) toggle** | Enables/disables the agent's ability to call MCP tools |
| **Top-K selector** | Sets how many document chunks are retrieved per query (1, 3, or 5) |
| **Evidence button** | Shows/hides the right-side vector evidence inspector panel |

### Left Sidebar

| Section | What It Shows |
|---|---|
| **Status pill** | Green = Ollama is reachable; Red = Ollama is offline |
| **Vector Telemetry** | Total indexed chunks, embedding model name, chunk size / overlap, file type donut chart |
| **Knowledge Base** | List of all files currently in `docs/`, their sizes, Upload and Re-index buttons |
| **Registered Tools** | Chips for every tool currently available to the agent |

### Evidence Inspector (Right Panel)

After every chat message, the right panel shows the exact ChromaDB chunks that were retrieved and injected into the prompt. Each card displays:
- Source filename and chunk index number
- The raw text of the chunk
- A similarity score ring (0–100%) derived from the L2 distance

You can also run a **standalone vector search** using the search box at the top of the panel — this lets you test ChromaDB retrieval directly without going through the agent.

### Document Modal

Clicking any filename (in the sidebar list, a source citation pill, or a chunk card) opens a full-screen reader showing the document's raw extracted text.

---

## 9. RAG Pipeline — How It Works

RAG (Retrieval-Augmented Generation) grounds the LLM's answer in your actual documents instead of relying on training-time knowledge.

### Full Pipeline — Step by Step

```
docs/ directory
      │
      │  load_documents()
      ▼
┌─────────────────────┐
│   Document Loader   │  Reads .txt, .md as UTF-8
│   (loader.py)       │  Extracts .pdf with pymupdf (text layer + embedded image OCR)
│                     │  Extracts images with pytesseract OCR
└──────────┬──────────┘
           │
           │  chunk_documents()
           ▼
┌─────────────────────┐
│   Text Chunker      │  Splits each document into overlapping character windows
│   (pipeline.py)     │
│                     │  Example (chunk_size=500, overlap=100):
│                     │
│  Doc text: "AAAA...BBBB...CCCC..."
│                     │
│  Chunk 0: chars 0–500        [AAAA...BBBB]
│  Chunk 1: chars 400–900      [BBBB...CCCC]   ← 100-char overlap
│  Chunk 2: chars 800–1300     [CCCC...]
│                     │
│  Splits prefer newlines / spaces to avoid cutting mid-word
└──────────┬──────────┘
           │
           │  OllamaEmbedder.embed_texts()
           ▼
┌─────────────────────┐
│   Ollama Embedder   │  Sends chunk text to nomic-embed-text via Ollama API
│   (pipeline.py)     │  Receives a dense float vector per chunk (e.g. 768 dims)
│                     │  Processed in batches of 16 to avoid overloading Ollama
└──────────┬──────────┘
           │
           │  LocalVectorStore.upsert_chunks()
           ▼
┌─────────────────────┐
│   ChromaDB          │  Persists chunk text, vector, and metadata (source, chunk_index)
│   (.chroma_db/)     │  Uses upsert — re-indexing a file never creates duplicate entries
│                     │  Stored on disk; survives server restarts
└─────────────────────┘

                            ── At query time ──

User question
      │
      │  OllamaEmbedder.embed_texts([question])
      ▼
  question vector
      │
      │  LocalVectorStore.query(top_k=3)
      ▼
  Top-3 chunks by L2 distance
      │
      │  format_context()
      ▼
  Formatted context block injected into the LLM prompt:

  "Retrieved Local Document Context:
   [1] Source: assignment_guidelines.txt (chunk 2)
   ...text...

   [2] Source: local_rag_architecture.md (chunk 0)
   ...text...

   User Question: <your question>
   Answer using the retrieved context above, citing source filenames."
```

### Why Overlapping Chunks?

Without overlap, a sentence that falls exactly at a chunk boundary gets split in half — one chunk has the first part, the next has the second part, and neither makes full sense. The 100-character overlap ensures that boundary context appears in at least one complete chunk.

### Incremental Indexing

When you upload a single new file, only that file is re-chunked and embedded. Existing chunks in ChromaDB are not touched. This is handled by `RAGPipeline.index_file()`, which uses ChromaDB's `upsert` operation to insert or replace by chunk ID.

---

## 10. MCP Tools — How They Work

MCP (Model Context Protocol) is a standard that lets an LLM agent call external functions during its reasoning loop. This project runs a **local stdio MCP server** as a subprocess.

### Available Tools

| Tool | Signature | What It Does |
|---|---|---|
| `list_docs` | `list_docs() → list[str]` | Returns the names of all files in the `docs/` directory |
| `read_doc` | `read_doc(filename: str) → str` | Returns the full extracted text of a named document |
| `get_current_datetime` | `get_current_datetime() → str` | Returns the current local date and time in ISO-8601 format |
| `calculate` | `calculate(expression: str) → str` | Evaluates a safe arithmetic expression (e.g. `"(128 * 4) + 64"`) |

### How Tool Calls Work at Runtime

```
Agent receives user message
         │
         │  (ReAct loop, up to 6 iterations)
         ▼
Agent decides: "I need to call a tool"
         │
         │  AgentScope → MCPClient → stdio pipe → MCP server process
         ▼
MCP server executes the tool function
         │
         │  Returns result back over stdio
         ▼
Agent receives tool result, incorporates it into reasoning
         │
         ▼
Agent produces final answer (may call another tool first)
```

### MCP Server Transport

The bundled MCP server (`local_assistant/mcp/server.py`) runs as a **subprocess** of the web server. Communication happens over **stdio** (standard input/output pipes) using the MCP protocol. This means:
- No network port is opened for the MCP server
- The server starts when the web app starts and is killed when it exits
- An external HTTP MCP server can be substituted via `MCP_SERVER_URL` in `.env`

### Security Boundaries

The `read_doc` and `list_docs` tools are sandboxed to the `docs/` directory. Any path that would escape the docs directory (e.g. `../../etc/passwd`) is rejected with a `PermissionError` before the file is read.

The `calculate` tool uses Python's AST parser to evaluate only literal numbers and the five basic operators (`+`, `-`, `*`, `/`, `**`). It never calls `eval()` on arbitrary strings.

---

## 11. RAG vs MCP — When Each Is Used

These two systems serve different purposes and can be used together or independently.

| | RAG (Docs toggle) | MCP (Tools toggle) |
|---|---|---|
| **Purpose** | Inject relevant document passages into the prompt before the LLM runs | Let the agent call functions dynamically during its reasoning loop |
| **Timing** | Happens once, before the agent starts | Happens during the agent's ReAct loop, as many times as needed |
| **What it retrieves** | Top-K most similar text chunks from ChromaDB | Full document text, file lists, calculations, current time |
| **Requires Ollama embedding** | Yes | No |
| **Visible in Evidence panel** | Yes — chunk cards with similarity scores | No — tool calls are internal to the agent |
| **Good for** | "What does document X say about Y?" | "List all my files", "Calculate X", "Read the full text of file Z" |

### Interaction Between the Two

When both are enabled (the default), the agent has the richest capability:

1. RAG pre-fetches the most relevant chunks and puts them in the prompt
2. The agent can then also call `search_knowledge_base` (a RAG tool exposed via MCP) for a targeted follow-up search
3. The agent can call `read_doc` to fetch the complete text of a file it found interesting

When RAG is on and MCP is off, the agent gets the pre-fetched context but cannot call any tools. It answers from the injected context only.

When RAG is off and MCP is on, no context is pre-fetched. The agent must actively call `search_knowledge_base` or `read_doc` itself to find information.

When both are off, the agent answers from the LLM's training knowledge only — no document access of any kind.

---

## 12. What the Toggles Do Internally

### Docs (RAG) Toggle

```
Toggle ON  → use_rag: true  → ChromaDB query runs → context injected into prompt
Toggle OFF → use_rag: false → ChromaDB query skipped → raw question sent to LLM
```

**Detailed flow when OFF (`web_app.py → api_chat`):**
- `retrieved_chunks` stays empty
- `prompt_text` remains the user's raw question (no context block prepended)
- The response `sources` and `chunks` arrays are empty
- The Evidence Inspector shows "No vector chunks matched or RAG was disabled"

### Tools (MCP) Toggle

```
Toggle ON  → use_mcp: true  → Full MCP toolkit used (list_docs, read_doc, calculate, datetime, search_knowledge_base)
Toggle OFF → use_mcp: false → Minimal toolkit: only search_knowledge_base if RAG is on, else empty
```

**Detailed flow when OFF:**
- The full `MCPSessionManager.toolkit` is replaced with a plain `Toolkit(tools=[...])` containing only the RAG search tool (if RAG is enabled)
- The agent loses access to `list_docs`, `read_doc`, `get_current_datetime`, and `calculate`
- The `state_key` changes from `"ollama:mcp"` to `"ollama:nomcp"` — the agent gets a fresh conversation state to avoid mixing tool and non-tool history

### Top-K Selector

Controls how many chunks ChromaDB returns per query. Higher values give the agent more context but also increase prompt length and latency.

| Top-K | Chunks retrieved | Good for |
|---|---|---|
| 1 | 1 | Very targeted factual lookup |
| 3 | 3 | Balanced default |
| 5 | 5 | Broad topic summaries across a large document set |

---

## 13. CLI Mode

The CLI (`assistant_agent.py`) runs the same underlying pipeline as the web app, without the HTTP server.

### All CLI Options

```
usage: assistant_agent.py [-h] [-p PROMPT] [-i] [--provider {ollama,gemini}]
                          [--reindex] [--top-k TOP_K] [--no-rag] [--no-mcp]

optional arguments:
  -p, --prompt TEXT        Question to ask (single-turn mode)
  -i, --interactive        Start a multi-turn interactive session
  --provider {ollama,gemini}  Override the LLM provider from .env
  --reindex                Force a full rebuild of the ChromaDB index
  --top-k N                Number of chunks to retrieve (default: from .env)
  --no-rag                 Skip RAG retrieval entirely
  --no-mcp                 Skip connecting to the MCP server
```

### Example Session

```
$ python assistant_agent.py --interactive

RAG indexed chunks: 142 (store: .chroma_db)
MCP tools registered: list_docs, read_doc, get_current_datetime, calculate, search_knowledge_base
Provider: ollama | Model: llama3.2

Interactive mode (type 'exit' or 'quit' to stop).

You: What are the chunking parameters used?

Retrieved sources: local_rag_architecture.md, assignment_guidelines.txt
Assistant:
According to local_rag_architecture.md, the default chunking parameters are:
- Chunk size: 500 characters
- Chunk overlap: 100 characters
...
```

---

## 14. Adding New Documents

### Via the Web UI

1. Click the **Upload** button in the left sidebar
2. Select a file (`.pdf`, `.md`, `.txt`, `.png`, `.jpg`, `.jpeg`, `.webp`)
3. The file is saved to `docs/` and automatically indexed — only the new file is embedded, existing chunks are untouched
4. The document count and chunk count in the sidebar update immediately

### Via the File System

1. Copy the file into the `docs/` directory
2. Click the **Re-index** button (circular arrow) in the sidebar, or restart the server
3. The full index rebuilds and picks up the new file

### Via the CLI

```bash
python assistant_agent.py --reindex --prompt "Summarize the new document"
```

---

## 15. Supported File Types

| Extension | Extraction Method | Notes |
|---|---|---|
| `.txt` | UTF-8 text read | Direct, no processing needed |
| `.md` | UTF-8 text read | Markdown formatting preserved as plain text |
| `.pdf` | pymupdf (primary) → pypdf (fallback) | Extracts text layer page-by-page; also attempts OCR on embedded images if Tesseract is installed |
| `.png` | pytesseract OCR | Requires Tesseract installation |
| `.jpg` / `.jpeg` | pytesseract OCR | Requires Tesseract installation |
| `.webp` | pytesseract OCR | Requires Tesseract installation |

**Note on scanned PDFs:** A PDF that consists entirely of scanned images (no text layer) will extract nothing unless Tesseract is installed. With Tesseract, the embedded images in each page are OCR'd automatically.

---

## 16. Troubleshooting

### "Ollama Offline" status pill is red

```bash
# Check if Ollama is running
ollama list

# Start the Ollama server if it's not running
ollama serve
```

### "RAG retrieval failed" error on first query

This usually means the embedding model is not pulled:

```bash
ollama pull nomic-embed-text
```

### Chat model not found

```bash
ollama pull llama3.2
```

### Answers seem outdated or don't mention your documents

The vector store may be empty or stale. Click the **Re-index** button in the sidebar, or run:

```bash
python assistant_agent.py --reindex --prompt "test"
```

### MCP tools not appearing in the sidebar chip list

The MCP server failed to start. Check terminal output for errors. Common causes:
- A Python import error in `local_assistant/mcp/server.py`
- Missing `mcp` package — run `pip install -r requirements.txt` again

### PDF shows no extracted text

The PDF is likely a scanned image-only PDF. Install Tesseract (see [Prerequisites](#4-prerequisites)) and re-index.

### Port 8000 already in use

```bash
# Change the port
python -c "import uvicorn; uvicorn.run('web_app:app', host='127.0.0.1', port=8080)"
```

Or kill the process using port 8000:

```bash
# Windows
netstat -ano | findstr :8000
taskkill /PID <PID> /F
```

---

## 17. Frequently Asked Questions

**Q: Does this send my documents to any external server?**
No. All document processing, embedding, and inference happens locally using Ollama. If you configure `LLM_PROVIDER=gemini`, your prompts (including retrieved context) are sent to Google's API, but your raw document files are never uploaded anywhere.

**Q: Can I use a different chat model?**
Yes. Any model supported by Ollama works. Set `OLLAMA_CHAT_MODEL=<model_name>` in `.env` and run `ollama pull <model_name>`. Models with tool-calling support (like `llama3.2`, `qwen2.5`, `mistral-nemo`) work best.

**Q: Can I use a different embedding model?**
Yes. Set `OLLAMA_EMBED_MODEL=<model_name>` and re-index. Note: changing the embedding model invalidates the existing ChromaDB index because the vector dimensions and space change. Delete `.chroma_db/` before re-indexing with a new embedding model.

**Q: What happens to the vector index when I restart the server?**
Nothing — ChromaDB persists to disk in `.chroma_db/`. The index survives restarts. Documents are only re-indexed if you explicitly click Re-index or pass `--reindex` to the CLI.

**Q: Why does the first query after startup sometimes take longer?**
The server warms the index in the background on startup. If Ollama is reachable and the store is empty, it starts indexing immediately. The first query may also load the Ollama model into GPU/CPU memory if it was not already loaded.

**Q: What is the ReAct loop?**
ReAct (Reasoning + Acting) is the agent strategy used by AgentScope. The agent alternates between thinking ("I need to call `list_docs` to find the right file") and acting (calling the tool). It repeats up to 6 iterations before producing a final answer. This lets it chain multiple tool calls — for example, listing files, then reading a specific one, then answering.

**Q: How is the similarity score in the Evidence Inspector calculated?**
ChromaDB returns L2 (Euclidean) distance. The UI converts this to a 0–100% visual score using `100 / (1 + distance × 0.5)`. A score closer to 100% means the chunk is very close to the query in embedding space — i.e., highly relevant.

**Q: Can I add an external MCP server?**
Yes. Set `MCP_SERVER_URL=http://your-server/mcp` for an HTTP server, or set `MCP_SERVER_COMMAND` and `MCP_SERVER_ARGS` for a stdio server. The bundled server is ignored when either override is set.

**Q: How do I clear the conversation history?**
Click the **New Chat** button in the sidebar. This calls `/api/reset` on the backend, which clears the AgentScope `AgentState` for all providers, wiping all turn history.
