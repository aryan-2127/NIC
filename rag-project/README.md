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
13. [Streaming Responses](#13-streaming-responses)
14. [CLI Mode](#14-cli-mode)
15. [Adding New Documents](#15-adding-new-documents)
16. [Supported File Types](#16-supported-file-types)
17. [Troubleshooting](#17-troubleshooting)
18. [Frequently Asked Questions](#18-frequently-asked-questions)

---

## 1. What This Project Does

This system lets you upload your own documents (PDFs, Markdown, text files, images) and ask natural-language questions about them. The assistant retrieves the most relevant passages from your documents, injects that context into the prompt, and generates a grounded answer — with clickable citations showing exactly which file the information came from.

Responses stream token-by-token to the browser (like ChatGPT), so you see the answer as it is generated rather than waiting for the full response.

The system also exposes a set of **MCP tools** (a standard protocol for AI tool use) that the agent can call during its reasoning loop to list documents, read a full document, perform arithmetic, or fetch the current date and time in **Indian Standard Time (IST)**.

**Key properties:**
- Runs 100% locally using Ollama — no cloud API required
- All documents and vector embeddings stay on your machine
- Token-by-token streaming via Server-Sent Events (SSE)
- Full-featured browser UI with a live vector evidence inspector

---

## 2. System Architecture

### High-Level Data Flow

```
┌─────────────────────────────────────────────────────────────────────┐
│                        USER (Browser)                               │
│                  types a question, clicks Send                      │
└──────────────────────────────┬──────────────────────────────────────┘
                               │  POST /api/chat/stream  (SSE)
                               ▼
┌─────────────────────────────────────────────────────────────────────┐
│                    web_app.py  (Starlette / Uvicorn)                │
│                                                                     │
│   1. Read use_rag, use_mcp, top_k flags from request                │
│   2. If use_rag  → query ChromaDB, prepend context to prompt        │
│   3. If use_mcp  → use full MCP toolkit; else minimal toolkit       │
│      (get_current_datetime always available regardless of toggle)   │
│   4. Create AgentScope ReAct Agent with stream=True                 │
│   5. Stream TextBlockDeltaEvents to browser as SSE frames           │
│   6. Send final "done" frame: sources + chunks + latency            │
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
        │                               │    → returns IST time    │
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
| **Web Backend** | `web_app.py` | HTTP server, routes, SSE streaming, agent orchestration |
| **CLI Entry Point** | `assistant_agent.py` | Terminal-based Q&A, same logic without the web layer |
| **RAG Pipeline** | `local_assistant/rag/pipeline.py` | Load → chunk → embed → store → retrieve |
| **Document Loader** | `local_assistant/rag/loader.py` | Extract text from PDF, MD, TXT, images (OCR) |
| **MCP Server** | `local_assistant/mcp/server.py` | Expose 4 tools over stdio transport; datetime in IST |
| **MCP Client** | `local_assistant/mcp/client.py` | Connect to server, register tools with AgentScope |
| **Config** | `local_assistant/config.py` | Load all settings from `.env` |
| **Frontend** | `static/index.html`, `static/app.js`, `static/styles.css` | Browser UI, SSE stream reader |

---

## 3. Project Structure

```
rag-project/
│
├── web_app.py                      ← Starlette web server + SSE streaming endpoint
├── assistant_agent.py              ← CLI entry point + SYSTEM_PROMPT + model builders
├── requirements.txt                ← Python dependencies
├── .env                            ← Your local config (not committed)
├── .env.example                    ← Config template
├── START.bat                       ← One-click launcher (Windows)
│
├── local_assistant/
│   ├── config.py                   ← Loads .env into a typed config object
│   ├── rag/
│   │   ├── pipeline.py             ← Full RAG pipeline (chunk, embed, store, retrieve)
│   │   └── loader.py               ← Text extraction (PDF, MD, TXT, images via OCR)
│   └── mcp/
│       ├── server.py               ← MCP stdio server — 4 tools, datetime in IST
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
│   ├── app.js                      ← Frontend logic + SSE stream reader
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

Required only if you want to extract text from image files (`.png`, `.jpg`, etc.) or from scanned PDFs that have no text layer.

**Windows:** https://github.com/UB-Mannheim/tesseract/wiki  
**Linux:** `sudo apt install tesseract-ocr`  
**macOS:** `brew install tesseract`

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

### Step 7 — Start the server

**Windows (recommended):**
```
Double-click START.bat
```

**Any platform:**
```bash
python web_app.py
```

Then open your browser at: **http://127.0.0.1:8000**

---

## 6. Configuration Reference

All settings are read from `.env` at startup. None are required to change for a default local run.

| Variable | Default | Description |
|---|---|---|
| `OLLAMA_BASE_URL` | `http://localhost:11434` | URL where Ollama is running |
| `OLLAMA_CHAT_MODEL` | `qwen2.5:3b` | Ollama model used for chat/reasoning |
| `OLLAMA_EMBED_MODEL` | `nomic-embed-text` | Ollama model used to generate embeddings |
| `DOCS_DIR` | `docs` | Directory scanned for documents |
| `CHROMA_PERSIST_DIR` | `.chroma_db` | Where ChromaDB stores its vector index on disk |
| `RAG_CHUNK_SIZE` | `500` | Maximum characters per text chunk |
| `RAG_CHUNK_OVERLAP` | `100` | Characters of overlap between consecutive chunks |
| `RAG_TOP_K` | `3` | Default number of chunks retrieved per query |
| `MCP_SERVER_URL` | _(empty)_ | Use an external HTTP MCP server instead of the bundled one |
| `MCP_SERVER_COMMAND` | _(empty)_ | Use an external stdio MCP server instead of the bundled one |
| `MCP_SERVER_ARGS` | _(empty)_ | Arguments for `MCP_SERVER_COMMAND` |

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
4. Serve the web UI with token-by-token streaming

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
  │  • Ollama status pill      │           │  • Streaming message bubbles  │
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
| **Tools (MCP) toggle** | Enables/disables the full MCP tool set (list_docs, read_doc, calculate, datetime) |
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

After every chat message, the right panel shows the exact ChromaDB chunks retrieved and injected into the prompt. Each card displays:
- Source filename and chunk index number
- The raw text of the chunk
- A similarity score ring (0–100%) derived from the L2 distance

You can also run a **standalone vector search** using the search box at the top of the panel to test ChromaDB retrieval directly without going through the agent.

### Document Modal

Clicking any filename (in the sidebar list, a source citation pill, or a chunk card) opens the document reader with its extracted text. Use **Find in document** to highlight matching text; the solid warm-yellow highlight keeps the text readable. Click **View original** to open the source PDF, image, text, or Markdown file in a new browser tab. The browser may ask to allow pop-ups.

The Knowledge Base panel starts wider and has a draggable edge to adjust its width. Drag the small horizontal handle below the document list to change how much vertical space the list uses; both sizes are remembered in the browser. Admins see a remove control beside each file. Removing a file asks for confirmation, deletes it from `docs/`, and removes its indexed passages. Regular users cannot upload, re-index, remove files, or reset the knowledge base.

Use the prominent **Sign out** button in the sidebar to end the current tab's session.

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
│   (loader.py)       │  Extracts .pdf with pymupdf (text layer)
│                     │  OCR on embedded PDF images via pytesseract
│                     │  OCR on standalone images (.png/.jpg/.webp)
└──────────┬──────────┘
           │
           │  chunk_documents()
           ▼
┌─────────────────────┐
│   Text Chunker      │  Splits each document into overlapping character windows
│   (pipeline.py)     │
│                     │  Example (chunk_size=500, overlap=100):
│                     │
│  Chunk 0: chars   0–500
│  Chunk 1: chars 400–900   ← 100-char overlap
│  Chunk 2: chars 800–1300
│                     │
│  Splits prefer newlines / spaces to avoid cutting mid-word
└──────────┬──────────┘
           │
           │  OllamaEmbedder.embed_texts()
           ▼
┌─────────────────────┐
│   Ollama Embedder   │  Sends chunk text to nomic-embed-text via Ollama API
│   (pipeline.py)     │  Receives a dense float vector per chunk (e.g. 768 dims)
│                     │  Processed in batches of 16
└──────────┬──────────┘
           │
           │  LocalVectorStore.upsert_chunks()
           ▼
┌─────────────────────┐
│   ChromaDB          │  Persists chunk text, vector, and metadata
│   (.chroma_db/)     │  Upsert — re-indexing never creates duplicates
│                     │  Stored on disk; survives server restarts
└─────────────────────┘

                            ── At query time ──

User question → embed → query ChromaDB → top-K chunks by L2 distance
      │
      ▼
  Formatted context block injected into the LLM prompt:

  "Retrieved Local Document Context:
   [1] Source: assignment_guidelines.txt (chunk 2)  ...text...
   [2] Source: local_rag_architecture.md (chunk 0)  ...text...

   User Question: <your question>
   Answer using the retrieved context above, citing source filenames."
```

### Why Overlapping Chunks?

Without overlap, a sentence at a chunk boundary gets split across two chunks and neither makes full sense. The 100-character overlap ensures that boundary context appears in at least one complete chunk.

### Incremental Indexing

When you upload a single new file, only that file is re-chunked and embedded. Existing chunks in ChromaDB are not touched, handled by ChromaDB's `upsert` via chunk ID.

---

## 10. MCP Tools — How They Work

MCP (Model Context Protocol) is a standard that lets an LLM agent call external functions during its reasoning loop. This project runs a **local stdio MCP server** as a subprocess.

### Available Tools

| Tool | Signature | What It Does |
|---|---|---|
| `list_docs` | `() → list[str]` | Returns the names of all files in `docs/` |
| `read_doc` | `(filename: str) → str` | Returns the full extracted text of a named document |
| `get_current_datetime` | `() → str` | Returns the current date and time in **IST (UTC+5:30)** in ISO-8601 format |
| `calculate` | `(expression: str) → str` | Evaluates a safe arithmetic expression (e.g. `"(128 * 4) + 64"`) |

> **Note:** `get_current_datetime` always returns IST regardless of the server OS timezone. It is also injected into the fallback toolkit automatically, so it works even when the MCP toggle is off.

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
MCP server executes the tool function and returns result
         │
         ▼
Agent incorporates result into reasoning, may call another tool
         │
         ▼
Agent produces final answer, streamed token-by-token to browser
```

### MCP Server Transport

The bundled MCP server (`local_assistant/mcp/server.py`) runs as a **subprocess** of the web server. Communication happens over **stdio pipes** using the MCP protocol. No network port is opened for the MCP server. An external HTTP MCP server can be substituted via `MCP_SERVER_URL` in `.env`.

### Security Boundaries

`read_doc` and `list_docs` are sandboxed to the `docs/` directory. Any path escaping the docs directory is rejected before the file is opened.

`calculate` uses Python's AST parser — only literal numbers and the five basic operators (`+`, `-`, `*`, `/`, `**`). `eval()` is never called on arbitrary strings.

---

## 11. RAG vs MCP — When Each Is Used

| | RAG (Docs toggle) | MCP (Tools toggle) |
|---|---|---|
| **Purpose** | Inject relevant document passages into the prompt before the LLM runs | Let the agent call functions dynamically during its reasoning loop |
| **Timing** | Once, before the agent starts | During the ReAct loop, as many times as needed |
| **What it retrieves** | Top-K most similar text chunks from ChromaDB | Full document text, file lists, calculations, current IST time |
| **Requires Ollama embedding** | Yes | No |
| **Visible in Evidence panel** | Yes — chunk cards with similarity scores | No — tool calls are internal to the agent |
| **Good for** | "What does document X say about Y?" | "List all my files", "What time is it?", "Read the full text of file Z" |

### Interaction Between the Two

**Both on (default):** Richest capability. RAG pre-fetches the most relevant chunks; the agent can also call `search_knowledge_base` for a targeted follow-up, then `read_doc` for full text.

**RAG on, MCP off:** Pre-fetched context in prompt, but no full MCP tool set. `get_current_datetime` is still available via the fallback toolkit.

**RAG off, MCP on:** No pre-fetch. Agent must call `search_knowledge_base` or `read_doc` itself to find information.

**Both off:** LLM answers from training knowledge only — no document access.

---

## 12. What the Toggles Do Internally

### Docs (RAG) Toggle

```
Toggle ON  → use_rag=true  → ChromaDB query runs → context injected into prompt
Toggle OFF → use_rag=false → ChromaDB skipped    → raw question sent to LLM
```

When off, `retrieved_chunks` is empty, `prompt_text` is the user's raw question, and the Evidence Inspector shows "No vector chunks matched or RAG was disabled."

### Tools (MCP) Toggle

```
Toggle ON  → full MCP toolkit: list_docs, read_doc, calculate,
             get_current_datetime, search_knowledge_base
Toggle OFF → minimal toolkit: get_current_datetime + search_knowledge_base (if RAG on)
```

`get_current_datetime` is **always** present in the toolkit regardless of this toggle.

### Top-K Selector

| Top-K | Chunks retrieved | Good for |
|---|---|---|
| 1 | 1 | Very targeted factual lookup |
| 3 | 3 | Balanced default |
| 5 | 5 | Broad topic summaries across a large document set |

---

## 13. Streaming Responses

Responses are delivered token-by-token using **Server-Sent Events (SSE)** over a persistent HTTP connection — the same technique used by ChatGPT.

### How It Works

```
Browser                              Server (web_app.py)
  │                                        │
  │── POST /api/chat/stream ──────────────▶│
  │                                        │  Agent runs with stream=True
  │◀── data: {"type":"delta","delta":"The"}│  TextBlockDeltaEvent fires
  │◀── data: {"type":"delta","delta":" answer"}
  │◀── data: {"type":"delta","delta":" is..."}
  │          ...one frame per token...     │
  │◀── data: {"type":"done","sources":[...],"latency_ms":1240}
  │                                        │
```

### SSE Frame Types

| Frame type | When sent | Payload fields |
|---|---|---|
| `delta` | Every token from the model | `type`, `delta` |
| `done` | Stream complete | `type`, `sources`, `chunks`, `latency_ms`, `provider`, `model` |
| `error` | Any exception | `type`, `error` |

### Fallback for Tool-Call Turns

When the agent spends a turn calling a tool (e.g. `get_current_datetime`), the model writes the final answer after receiving the tool result. The server handles cases where this answer arrives as a single non-streaming block using two fallback layers:

1. **`TextBlockEndEvent`** — fires at the end of each text block and carries the full block text
2. **`ReplyEndEvent` → `AgentState.get_reply_message()`** — last resort, reads the final assembled message directly from agent state

This ensures the browser never receives a blank response.

---

## 14. CLI Mode

The CLI (`assistant_agent.py`) runs the same underlying pipeline as the web app, without the HTTP server.

### All CLI Options

```
usage: assistant_agent.py [-h] [-p PROMPT] [-i] [--reindex] [--top-k TOP_K] [--no-rag] [--no-mcp]

optional arguments:
  -p, --prompt TEXT           Question to ask (single-turn mode)
  -i, --interactive           Start a multi-turn interactive session

  --reindex                   Force a full rebuild of the ChromaDB index
  --top-k N                   Number of chunks to retrieve (default: from .env)
  --no-rag                    Skip RAG retrieval entirely
  --no-mcp                    Skip connecting to the MCP server
```

### Example Session

```
$ python assistant_agent.py --interactive

RAG indexed chunks: 142 (store: .chroma_db)
MCP tools registered: list_docs, read_doc, get_current_datetime, calculate, search_knowledge_base
Provider: ollama | Model: llama3.2

Interactive mode (type 'exit' or 'quit' to stop).

You: What time is it?

> **Note:** `get_current_datetime` always returns IST regardless of the server OS timezone. It also works when the MCP toggle is off — it is injected into the fallback toolkit automatically.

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
MCP server executes the tool function and returns result
         │
         ▼
Agent incorporates result into reasoning, may call another tool
         │
         ▼
Agent produces final answer, streamed token-by-token to browser
```

### MCP Server Transport

The bundled MCP server (`local_assistant/mcp/server.py`) runs as a **subprocess** of the web server. Communication happens over **stdio pipes** using the MCP protocol. No network port is opened for the MCP server. An external HTTP MCP server can be substituted via `MCP_SERVER_URL` in `.env`.

### Security Boundaries

`read_doc` and `list_docs` are sandboxed to the `docs/` directory. Any path escaping the docs directory is rejected before the file is opened.

`calculate` uses Python's AST parser — only literal numbers and the five basic operators (`+`, `-`, `*`, `/`, `**`). `eval()` is never called on arbitrary strings.

---

## 11. RAG vs MCP — When Each Is Used

| | RAG (Docs toggle) | MCP (Tools toggle) |
|---|---|---|
| **Purpose** | Inject relevant document passages into the prompt before the LLM runs | Let the agent call functions dynamically during its reasoning loop |
| **Timing** | Once, before the agent starts | During the ReAct loop, as many times as needed |
| **What it retrieves** | Top-K most similar text chunks from ChromaDB | Full document text, file lists, calculations, current IST time |
| **Requires Ollama embedding** | Yes | No |
| **Visible in Evidence panel** | Yes — chunk cards with similarity scores | No — tool calls are internal to the agent |
| **Good for** | "What does document X say about Y?" | "List all my files", "What time is it?", "Read the full text of file Z" |

### Interaction Between the Two

**Both on (default):** Richest capability. RAG pre-fetches the most relevant chunks; the agent can also call `search_knowledge_base` for a targeted follow-up, then `read_doc` for full text.

**RAG on, MCP off:** Pre-fetched context in prompt, but no tool calls. `get_current_datetime` is still available via the fallback toolkit.

**RAG off, MCP on:** No pre-fetch. Agent must call `search_knowledge_base` or `read_doc` itself to find information.

**Both off:** LLM answers from training knowledge only — no document access.

---

## 12. What the Toggles Do Internally

### Docs (RAG) Toggle

```
Toggle ON  → use_rag=true  → ChromaDB query runs → context injected into prompt
Toggle OFF → use_rag=false → ChromaDB skipped    → raw question sent to LLM
```

When off, `retrieved_chunks` is empty, `prompt_text` is the user's raw question, and the Evidence Inspector shows "No vector chunks matched or RAG was disabled."

### Tools (MCP) Toggle

```
Toggle ON  → full MCP toolkit: list_docs, read_doc, calculate, get_current_datetime,
             search_knowledge_base
Toggle OFF → minimal toolkit: get_current_datetime + search_knowledge_base (if RAG on)
```

`get_current_datetime` is **always** present in the toolkit regardless of this toggle.

### Top-K Selector

| Top-K | Chunks retrieved | Good for |
|---|---|---|
| 1 | 1 | Very targeted factual lookup |
| 3 | 3 | Balanced default |
| 5 | 5 | Broad topic summaries across a large document set |

---

## 13. Streaming Responses

Responses are delivered token-by-token using **Server-Sent Events (SSE)** over a persistent HTTP connection — the same technique used by ChatGPT.

### How It Works

```
Browser                              Server (web_app.py)
  │                                        │
  │── POST /api/chat/stream ──────────────▶│
  │                                        │  Agent runs with stream=True
  │◀── data: {"type":"delta","delta":"The"}│  TextBlockDeltaEvent fires
  │◀── data: {"type":"delta","delta":" answer"}
  │◀── data: {"type":"delta","delta":" is..."}
  │          ...one frame per token...     │
  │◀── data: {"type":"done", "sources":[...], "latency_ms":1240}
  │                                        │
```

### SSE Frame Types

| Frame type | When sent | Payload |
|---|---|---|
| `delta` | Every token from the model | `{ type, delta }` |
| `done` | Stream complete | `{ type, sources, chunks, latency_ms, provider, model }` |
| `error` | Any exception | `{ type, error }` |

### Fallback for Tool-Call Turns

When the agent spends a turn calling a tool (e.g. `get_current_datetime`), there may be no `TextBlockDeltaEvent` tokens during tool execution. The server handles this with two fallback layers:

1. **`TextBlockEndEvent`** — fires at the end of each text block and carries the full block text
2. **`ReplyEndEvent` → `AgentState.get_reply_message()`** — last resort, reads the final assembled message from agent state

This ensures the browser never receives a blank response even when the entire answer is produced in a single non-streaming block after a tool call.

---

## 14. CLI Mode

The CLI (`assistant_agent.py`) runs the same underlying pipeline as the web app, without the HTTP server.

### All CLI Options

```
usage: assistant_agent.py [-h] [-p PROMPT] [-i] [--reindex] [--top-k TOP_K] [--no-rag] [--no-mcp]

optional arguments:
  -p, --prompt TEXT           Question to ask (single-turn mode)
  -i, --interactive           Start a multi-turn interactive session

  --reindex                   Force a full rebuild of the ChromaDB index
  --top-k N                   Number of chunks to retrieve (default: from .env)
  --no-rag                    Skip RAG retrieval entirely
  --no-mcp                    Skip connecting to the MCP server
```

### Example Session

```
$ python assistant_agent.py --interactive

RAG indexed chunks: 142 (store: .chroma_db)
MCP tools registered: list_docs, read_doc, get_current_datetime, calculate, search_knowledge_base
Provider: ollama | Model: llama3.2

Interactive mode (type 'exit' or 'quit' to stop).

You: What time is it?

Assistant:
It is currently 2026-12-08T15:40:06+05:30 (IST).

You: Summarize the RAG pipeline

Assistant:
According to local_rag_architecture.md, the RAG pipeline works as follows...



---

## 15. Adding New Documents

### Via the Web UI

1. Click the **Upload** button in the left sidebar
2. Select a file (.pdf, .md, .txt, .png, .jpg, .jpeg, .webp)
3. The file is saved to docs/ and automatically indexed -- only the new file is embedded, existing chunks are untouched
4. The document count and chunk count in the sidebar update immediately

Uploading, re-indexing, and removing documents require an admin account. Admins can remove a file with the trash control beside its name in the Knowledge Base list; the app confirms before deleting both the source file and its indexed chunks. Changes to the server code require restarting the app with `START.bat` because the launcher does not enable automatic reload.

### Via the File System

1. Copy the file into the docs/ directory
2. Click the **Re-index** button (circular arrow) in the sidebar, or restart the server
3. The full index rebuilds and picks up the new file

### Via the CLI

    python assistant_agent.py --reindex --prompt "Summarize the new document"

---

## 16. Supported File Types

| Extension | Extraction Method | Notes |
|---|---|---|
| .txt | UTF-8 text read | Direct, no processing needed |
| .md | UTF-8 text read | Markdown formatting preserved as plain text |
| .pdf | pymupdf (primary) then pypdf (fallback) | Extracts text layer page-by-page; OCRs embedded images if Tesseract is installed |
| .png | pytesseract OCR | Requires Tesseract installation |
| .jpg / .jpeg | pytesseract OCR | Requires Tesseract installation |
| .webp | pytesseract OCR | Requires Tesseract installation |

**Note on scanned PDFs:** A PDF that consists entirely of scanned images (no text layer) will extract nothing unless Tesseract is installed. With Tesseract, the embedded images in each page are OCR'd automatically.

---

## 17. Troubleshooting

### Ollama status pill is red

    ollama list
    ollama serve

### RAG retrieval failed on first query

The embedding model is likely not pulled:

    ollama pull nomic-embed-text

### Chat model not found

    ollama pull llama3.2

### Answers seem outdated or don't mention your documents

The vector store may be empty or stale. Click **Re-index** in the sidebar, or run:

    python assistant_agent.py --reindex --prompt test

### MCP tools not appearing in the sidebar chip list

The MCP server failed to start. Check terminal output for errors. Common causes:
- A Python import error in local_assistant/mcp/server.py
- Missing mcp package -- run pip install -r requirements.txt again

### Date/time comes back as UTC instead of IST

Restart the server after the latest code update. The fix hardcodes IST (UTC+5:30) in the tool, independent of OS timezone.

### Response arrives all at once instead of streaming

The Ollama model builder must have stream=True (set in assistant_agent.py). Verify with:

    python -c "from assistant_agent import build_chat_model; print('OK')"

### PDF shows no extracted text

The PDF is likely a scanned image-only PDF. Install Tesseract (see Prerequisites section 4.3) and re-index.

### Port 8000 already in use

    # Windows
    netstat -ano | findstr :8000
    taskkill /PID 1234 /F

---

## 18. Frequently Asked Questions

**Q: Does this send my documents to any external server?**
No. All document processing, embedding, and inference happens locally using Ollama. Your documents never leave your machine.

**Q: Can I use a different chat model?**
Yes. Any model supported by Ollama works. Set OLLAMA_CHAT_MODEL=model_name in .env and run ollama pull model_name. Models with tool-calling support (llama3.2, qwen2.5, mistral-nemo) work best.

**Q: Can I use a different embedding model?**
Yes. Set OLLAMA_EMBED_MODEL=model_name and re-index. Changing the embedding model invalidates the existing ChromaDB index because vector dimensions change. Delete .chroma_db/ before re-indexing.

**Q: What happens to the vector index when I restart the server?**
Nothing -- ChromaDB persists to disk in .chroma_db/. The index survives restarts. Documents are only re-indexed if you click Re-index or pass --reindex to the CLI.

**Q: Why does the first query after startup sometimes take longer?**
The server warms the index in the background on startup. The first query may also load the Ollama model into GPU/CPU memory if it was not already loaded.

**Q: What is the ReAct loop?**
ReAct (Reasoning + Acting) is the agent strategy used by AgentScope. The agent alternates between thinking and acting (calling tools), up to 6 iterations, before producing a final answer. This lets it chain multiple tool calls.

**Q: How is the similarity score in the Evidence Inspector calculated?**
ChromaDB returns L2 (Euclidean) distance. The UI converts this to 0-100% using 100 / (1 + distance x 0.5). A score closer to 100% means the chunk is very close to the query in embedding space.

**Q: Can I add an external MCP server?**
Yes. Set MCP_SERVER_URL=http://your-server/mcp for an HTTP server, or set MCP_SERVER_COMMAND and MCP_SERVER_ARGS for a stdio server. The bundled server is ignored when either override is set.

**Q: How do I clear the conversation history?**
Click **New Chat** in the sidebar. This calls /api/reset on the backend, which clears the AgentScope AgentState for all providers.



## Logging

Structured logs are written to both `stderr` and rotating files in `LOG_DIR` (`logs/web.log`, `logs/mcp.log`, `logs/cli.log`). All log files are git-ignored (only `logs/.gitkeep` is tracked).

### Environment Variables

| Variable | Default | Meaning |
| --- | --- | --- |
| `LOG_LEVEL` | `INFO` | `DEBUG`, `INFO`, `WARNING`, or `ERROR` |
| `LOG_DIR` | `logs` | Directory for rotating log files |
| `LOG_MAX_BYTES` | `5242880` | Rotate log file at 5 MB |
| `LOG_BACKUP_COUNT` | `5` | Number of rotated backup files to keep |
| `LOG_USER_CONTENT` | `false` | If `true`, `DEBUG` logs may include question/answer text |

### Privacy Rules
- User questions, retrieved chunk text, document contents, and model answers are **never** logged at `INFO` or above.
- At `INFO`, only lengths, counts, filenames, `request_id`, flags, and timings are logged.
- The MCP stdio server writes logs only to `stderr` and `logs/mcp.log` (never `stdout`).

### Tailing Logs
- **Windows (PowerShell)**: `Get-Content logs\web.log -Wait`
- **macOS / Linux**: `tail -f logs/web.log`


## Workflow Studio

The web UI (`http://127.0.0.1:8000`) includes an interactive **Workflow** section (`static/workflow.js`) that visualizes and lets you inspect every stage of the local RAG + MCP pipeline:

- **Pipeline Overview & Document Loading**: Interactive architecture map and per-file extraction inspection.
- **Chunking Lab & Embedding**: Live chunking parameter exploration and Ollama `nomic-embed-text` embedding inspection.
- **Embedding Matrix (2D Heatmap & 3D Rotate)**: Interactive 3-axis 3D canvas (`X: Chunk Index`, `Y: Embed Value`, `Z: Dimension`) and 2D heatmap view.
- **Vector Space & ChromaDB Storage**: 2D/3D vector projection and stored chunk inspection.
- **Prompt Assembly, Agent & MCP Tools, Toggle Matrix, SSE Inspector, and Run Live**: Step-by-step ReAct loop animation, MCP tool tester, and live SSE token stream inspector.

## Document Search API

The API documentation is available at `http://127.0.0.1:8000/docs` (Swagger UI) and `http://127.0.0.1:8000/redoc` while the server is running. Swagger documents the JWT login, document search, and admin-only document deletion routes.

The browser app uses a themed sign-in page at `http://127.0.0.1:8000/login`. The prominent **Sign out** button ends the current tab's session; expired sessions return to the sign-in page.

1. Set `JWT_SECRET` in `.env` to a long random value and configure accounts with `APP_USERS=username:password:role,...` (`user` or `admin`). If `APP_USERS` is unset, demo accounts are available: `alice` / `alice123` (user) and `admin` / `admin123` (admin). Replace these before use outside a local demo.
2. Call `POST /api/auth/login` with `{"username":"alice","password":"alice123"}` to receive an access token. The same credentials can be used on the browser sign-in page.
3. Click **Authorize** in Swagger and enter the token, or pass it as `Authorization: Bearer <token>`.
4. Call `POST /api/documents/search` with `{"query":"your question","top_k":3}`. It searches the indexed chunks and returns source filename, chunk index, content, distance, and similarity score.

The authenticated client search API returns passages from documents already indexed by this application; it does not grant direct filesystem access. Existing browser UI routes, including `POST /api/search`, retain their paths and response formats and require a bearer token. The browser stores the token for the current tab session. Regular users can search and chat; only admins can upload, re-index, reset, or delete a document. Upload uses the existing `POST /api/docs/upload` route. `DELETE /api/docs/{filename}` removes that file and its indexed chunks; the source file is permanently removed from `docs/`.
