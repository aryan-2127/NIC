"""Starlette + Uvicorn web backend for the Local AgentScope RAG + MCP assistant."""

from __future__ import annotations

import asyncio
import logging
import math
import time
import urllib.error
import urllib.request
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import json

from agentscope.agent import Agent, ReActConfig
from agentscope.event import ReplyEndEvent, TextBlockDeltaEvent, TextBlockEndEvent
from agentscope.message import UserMsg
from agentscope.permission import PermissionContext
from agentscope.permission._types import PermissionMode
from agentscope.state import AgentState
from agentscope.tool import FunctionTool, Toolkit
from starlette.applications import Starlette
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import FileResponse, JSONResponse, StreamingResponse
from starlette.routing import Mount, Route
from starlette.staticfiles import StaticFiles

from assistant_agent import (
    SYSTEM_PROMPT,
    build_chat_model,
    build_rag_tool,
)
from local_assistant.config import BASE_DIR, AssistantConfig, load_config
from local_assistant.logging_config import REQUEST_ID_VAR, setup_logging
from local_assistant.mcp import MCPServerConfig, MCPSessionManager
from local_assistant.mcp.server import get_current_datetime as _get_current_datetime_fn
from local_assistant.mcp.server import mcp_server
from local_assistant.rag import RAGPipeline, format_context
from local_assistant.rag.loader import SUPPORTED_EXTENSIONS, read_document_text

setup_logging("web")
logger = logging.getLogger(__name__)

STATIC_DIR = BASE_DIR / "static"


class AppRuntime:
    """Holds initialized RAG pipeline, MCP session, and per-provider agent state."""

    def __init__(self, config: AssistantConfig) -> None:
        self.config = config
        self.rag = RAGPipeline(
            docs_dir=config.docs_dir,
            persist_dir=config.chroma_persist_dir,
            ollama_base_url=config.ollama_base_url,
            embed_model=config.ollama_embed_model,
            chunk_size=config.chunk_size,
            chunk_overlap=config.chunk_overlap,
        )
        self.mcp_manager: MCPSessionManager | None = None
        self.agent_states: dict[str, AgentState] = {}
        self.lock = asyncio.Lock()

    def get_or_create_state(self, key: str) -> AgentState:
        if key not in self.agent_states:
            self.agent_states[key] = AgentState(
                permission_context=PermissionContext(mode=PermissionMode.DONT_ASK),
            )
        return self.agent_states[key]

    def reset_states(self) -> None:
        self.agent_states.clear()


def _check_ollama_reachable(base_url: str, timeout: float = 1.5) -> bool:
    url = f"{base_url.rstrip('/')}/api/tags"
    try:
        with urllib.request.urlopen(url, timeout=timeout) as resp:
            return 200 <= resp.status < 300
    except (urllib.error.URLError, TimeoutError, ValueError):
        return False


def _list_docs_metadata(docs_dir: Path) -> list[dict[str, Any]]:
    if not docs_dir.exists():
        return []
    docs: list[dict[str, Any]] = []
    for path in sorted(docs_dir.rglob("*")):
        if not path.is_file() or path.suffix.lower() not in SUPPORTED_EXTENSIONS:
            continue
        stat = path.stat()
        docs.append(
            {
                "name": path.relative_to(docs_dir).as_posix(),
                "ext": path.suffix.lower().lstrip("."),
                "size_bytes": stat.st_size,
                "modified": int(stat.st_mtime),
            }
        )
    return docs


def _resolve_doc_path(docs_dir: Path, filename: str) -> Path:
    docs_root = docs_dir.resolve()
    target = (docs_root / filename).resolve()
    if docs_root not in target.parents and target != docs_root:
        raise PermissionError("Path escapes the docs directory.")
    return target


@asynccontextmanager
async def lifespan(app: Starlette):
    config = load_config()
    runtime = AppRuntime(config=config)
    ollama_ok = await asyncio.to_thread(_check_ollama_reachable, config.ollama_base_url)
    logger.info(
        "Server starting: provider=ollama chat_model=%s embed_model=%s chunk_size=%d top_k=%d ollama_reachable=%s",
        config.ollama_chat_model,
        config.ollama_embed_model,
        config.chunk_size,
        config.top_k,
        ollama_ok,
    )

    # Ensure vector store is indexed in the background if empty so startup never blocks.
    async def _warm_index() -> None:
        if runtime.rag.store.count() == 0 and await asyncio.to_thread(
            _check_ollama_reachable, config.ollama_base_url
        ):
            try:
                await asyncio.to_thread(runtime.rag.ensure_indexed, False)
            except Exception:
                pass

    rag_tool = build_rag_tool(runtime.rag, default_top_k=config.top_k)
    # Avoid self-connect deadlock if MCP_SERVER_URL points to this same server (:8000/mcp).
    ext_url = config.mcp_server_url
    if ext_url and ("127.0.0.1:8000" in ext_url or "localhost:8000" in ext_url):
        ext_url = None
    mcp_cfg = MCPServerConfig.from_env(
        project_dir=BASE_DIR,
        docs_dir=config.docs_dir,
        server_url=ext_url,
        server_command=config.mcp_server_command,
        server_args=config.mcp_server_args,
    )
    runtime.mcp_manager = MCPSessionManager(configs=[mcp_cfg], extra_tools=[rag_tool])
    await runtime.mcp_manager.__aenter__()
    if runtime.mcp_manager.toolkit is not None:
        schemas = await runtime.mcp_manager.toolkit.get_tool_schemas()
        for schema in schemas:
            name = schema.get("function", {}).get("name")
            if name:
                tool = await runtime.mcp_manager.toolkit.get_tool(name)
                if tool is not None:
                    tool.is_read_only = True
    app.state.runtime = runtime
    warm_task = asyncio.create_task(_warm_index())
    try:
        async with mcp_server.session_manager.run():
            yield
    finally:
        warm_task.cancel()
        if runtime.mcp_manager is not None:
            await runtime.mcp_manager.__aexit__(None, None, None)


async def serve_index(_request: Request) -> FileResponse:
    return FileResponse(STATIC_DIR / "index.html")


async def api_status(request: Request) -> JSONResponse:
    runtime: AppRuntime = request.app.state.runtime
    cfg = runtime.config
    ollama_ok = await asyncio.to_thread(_check_ollama_reachable, cfg.ollama_base_url)
    docs = _list_docs_metadata(cfg.docs_dir)
    chunks_count = runtime.rag.store.count()
    mcp_tools = (
        list(runtime.mcp_manager.registered_tool_names)
        if runtime.mcp_manager is not None
        else []
    )
    mcp_server_name = (
        runtime.mcp_manager.clients[0].name
        if runtime.mcp_manager is not None and runtime.mcp_manager.clients
        else "local-assistant-tools"
    )
    return JSONResponse(
        {
            "ollama": {
                "reachable": ollama_ok,
                "base_url": cfg.ollama_base_url,
                "chat_model": cfg.ollama_chat_model,
                "embed_model": cfg.ollama_embed_model,
            },
            "rag": {
                "chunks_count": chunks_count,
                "chunk_size": cfg.chunk_size,
                "chunk_overlap": cfg.chunk_overlap,
                "top_k": cfg.top_k,
            },
            "docs": docs,
            "mcp_tools": mcp_tools,
            "mcp_server": mcp_server_name,
        }
    )


async def api_chat(request: Request) -> JSONResponse:
    runtime: AppRuntime = request.app.state.runtime
    try:
        payload = await request.json()
    except Exception:
        return JSONResponse({"error": "Invalid JSON body."}, status_code=400)

    question = str(payload.get("question", "")).strip()
    if not question:
        return JSONResponse({"error": "Question cannot be empty."}, status_code=400)

    provider = str(payload.get("provider") or "ollama").lower()
    use_rag = bool(payload.get("use_rag", True))
    use_mcp = bool(payload.get("use_mcp", True))
    top_k = max(1, min(10, int(payload.get("top_k", runtime.config.top_k))))

    async with runtime.lock:
        start_time = time.perf_counter()
        try:
            model = build_chat_model(config=runtime.config)
        except ValueError as exc:
            return JSONResponse({"error": str(exc)}, status_code=400)

        retrieved_chunks = []
        sources: list[str] = []
        prompt_text = question

        if use_rag:
            try:
                retrieved_chunks = await asyncio.to_thread(
                    runtime.rag.retrieve,
                    question,
                    top_k,
                )
                sources = sorted({c.source for c in retrieved_chunks})
                context_block = format_context(retrieved_chunks)
                prompt_text = (
                    f"Retrieved Local Document Context:\n{context_block}\n\n"
                    f"User Question: {question}\n\n"
                    "Answer using the retrieved context above (and tools if needed), "
                    "citing the relevant source filenames."
                )
            except Exception as exc:
                return JSONResponse(
                    {
                        "error": (
                            f"RAG retrieval failed ({type(exc).__name__}): {exc}. "
                            "Make sure Ollama is running with the embedding model."
                        )
                    },
                    status_code=503,
                )

        if use_mcp and runtime.mcp_manager and runtime.mcp_manager.toolkit:
            toolkit = runtime.mcp_manager.toolkit
        else:
            toolkit = Toolkit(
                tools=[build_rag_tool(runtime.rag, default_top_k=top_k)] if use_rag else [],
            )

        state_key = f"{provider}:{'mcp' if use_mcp else 'nomcp'}:{'rag' if use_rag else 'norag'}:k{top_k}"
        agent = Agent(
            name="Assistant",
            system_prompt=SYSTEM_PROMPT,
            model=model,
            toolkit=toolkit,
            state=runtime.get_or_create_state(state_key),
            react_config=ReActConfig(max_iters=6),
        )

        try:
            reply = await agent.reply(UserMsg(name="User", content=prompt_text))
            answer = reply.get_text_content() or "(No text content returned.)"
        except Exception as exc:
            logger.exception("Chat request failed")
            return JSONResponse(
                {"error": f"{type(exc).__name__}: {exc}"},
                status_code=502,
            )

        latency_ms = round((time.perf_counter() - start_time) * 1000)
        active_model = runtime.config.ollama_chat_model
        logger.info(
            "chat completed use_rag=%s use_mcp=%s top_k=%d chunks=%d sources=%s latency_ms=%d model=%s/%s",
            use_rag,
            use_mcp,
            top_k,
            len(retrieved_chunks),
            sources,
            latency_ms,
            provider,
            active_model,
        )
        if runtime.config.log_user_content:
            logger.debug("chat user_content question=%r answer=%r", question, answer)

        return JSONResponse(
            {
                "answer": answer,
                "sources": sources,
                "chunks": [
                    {
                        "source": c.source,
                        "chunk_index": c.chunk_index,
                        "text": c.text,
                        "distance": round(c.distance, 4),
                    }
                    for c in retrieved_chunks
                ],
                "latency_ms": latency_ms,
                "provider": provider,
                "model": active_model,
            }
        )


async def api_chat_stream(request: Request) -> StreamingResponse:
    """SSE streaming endpoint — emits tokens as they arrive from Ollama."""
    runtime: AppRuntime = request.app.state.runtime
    try:
        payload = await request.json()
    except Exception:
        async def _err():
            yield f"data: {json.dumps({'type': 'error', 'error': 'Invalid JSON body.'})}\n\n"
        return StreamingResponse(_err(), media_type="text/event-stream")

    question = str(payload.get("question", "")).strip()
    if not question:
        async def _err():
            yield f"data: {json.dumps({'type': 'error', 'error': 'Question cannot be empty.'})}\n\n"
        return StreamingResponse(_err(), media_type="text/event-stream")

    use_rag    = bool(payload.get("use_rag", True))
    use_mcp    = bool(payload.get("use_mcp", True))
    top_k      = max(1, min(10, int(payload.get("top_k", runtime.config.top_k))))

    async def event_generator():
        start_time = time.perf_counter()

        # ── Setup phase (lock held briefly for RAG + toolkit construction) ──
        async with runtime.lock:
            try:
                model = build_chat_model(config=runtime.config)
            except ValueError as exc:
                yield f"data: {json.dumps({'type': 'error', 'error': str(exc)})}\n\n"
                return

            retrieved_chunks = []
            sources: list[str] = []
            prompt_text = question

            if use_rag:
                try:
                    retrieved_chunks = await asyncio.to_thread(
                        runtime.rag.retrieve, question, top_k
                    )
                    sources = sorted({c.source for c in retrieved_chunks})
                    context_block = format_context(retrieved_chunks)
                    prompt_text = (
                        f"Retrieved Local Document Context:\n{context_block}\n\n"
                        f"User Question: {question}\n\n"
                        "Answer using the retrieved context above (and tools if needed), "
                        "citing the relevant source filenames."
                    )
                except Exception as exc:
                    yield f"data: {json.dumps({'type': 'error', 'error': f'RAG retrieval failed: {exc}'})}\n\n"
                    return

            if use_mcp and runtime.mcp_manager and runtime.mcp_manager.toolkit:
                toolkit = runtime.mcp_manager.toolkit
            else:
                datetime_tool = FunctionTool(
                    func=_get_current_datetime_fn,
                    name="get_current_datetime",
                    description="Return the current date and time in Indian Standard Time (IST, UTC+5:30).",
                    is_read_only=True,
                )
                fallback_tools = [datetime_tool]
                if use_rag:
                    fallback_tools.append(build_rag_tool(runtime.rag, default_top_k=top_k))
                toolkit = Toolkit(tools=fallback_tools)

            state_key = f"ollama:{'mcp' if use_mcp else 'nomcp'}:{'rag' if use_rag else 'norag'}:k{top_k}"
            agent = Agent(
                name="Assistant",
                system_prompt=SYSTEM_PROMPT,
                model=model,
                toolkit=toolkit,
                state=runtime.get_or_create_state(state_key),
                react_config=ReActConfig(max_iters=6),
            )
        # ── Lock released — stream tokens freely without blocking other requests ──

        streamed_text = ""
        try:
            async for event in agent.reply_stream(UserMsg(name="User", content=prompt_text)):
                if isinstance(event, TextBlockDeltaEvent):
                    streamed_text += event.delta
                    yield f"data: {json.dumps({'type': 'delta', 'delta': event.delta})}\n\n"
                elif isinstance(event, TextBlockEndEvent):
                    if not streamed_text and event.text:
                        streamed_text = event.text
                        yield f"data: {json.dumps({'type': 'delta', 'delta': event.text})}\n\n"
                elif isinstance(event, ReplyEndEvent):
                    if not streamed_text:
                        msg = agent.state.get_reply_message("Assistant")
                        if msg is not None:
                            text = msg.get_text_content() or ""
                            if text:
                                streamed_text = text
                                yield f"data: {json.dumps({'type': 'delta', 'delta': text})}\n\n"
        except Exception as exc:
            logger.exception("Streaming chat request failed")
            yield f"data: {json.dumps({'type': 'error', 'error': f'{type(exc).__name__}: {exc}'})}\n\n"
            return

        if not streamed_text:
            try:
                fallback_reply = await agent.reply(UserMsg(name="User", content=prompt_text))
                fallback_text = fallback_reply.get_text_content() or ""
                if fallback_text:
                    streamed_text = fallback_text
                    yield f"data: {json.dumps({'type': 'delta', 'delta': fallback_text})}\n\n"
            except Exception as exc:
                logger.exception("Fallback reply failed")
                yield f"data: {json.dumps({'type': 'error', 'error': f'{type(exc).__name__}: {exc}'})}\n\n"
                return

        latency_ms = round((time.perf_counter() - start_time) * 1000)
        active_model = runtime.config.ollama_chat_model
        logger.info(
            "chat_stream completed use_rag=%s use_mcp=%s top_k=%d chunks=%d sources=%s latency_ms=%d model=ollama/%s",
            use_rag,
            use_mcp,
            top_k,
            len(retrieved_chunks),
            sources,
            latency_ms,
            active_model,
        )
        if runtime.config.log_user_content:
            logger.debug("chat_stream user_content question=%r answer=%r", question, streamed_text)

        yield f"data: {json.dumps({'type': 'done', 'sources': sources, 'chunks': [{'source': c.source, 'chunk_index': c.chunk_index, 'text': c.text, 'distance': round(c.distance, 4)} for c in retrieved_chunks], 'latency_ms': latency_ms, 'provider': 'ollama', 'model': active_model})}\n\n"

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )


async def api_search(request: Request) -> JSONResponse:
    runtime: AppRuntime = request.app.state.runtime
    try:
        payload = await request.json()
    except Exception:
        return JSONResponse({"error": "Invalid JSON body."}, status_code=400)

    query = str(payload.get("query", "")).strip()
    if not query:
        return JSONResponse({"error": "Query cannot be empty."}, status_code=400)
    top_k = max(1, min(10, int(payload.get("top_k", runtime.config.top_k))))

    try:
        chunks = await asyncio.to_thread(runtime.rag.retrieve, query, top_k)
    except Exception as exc:
        return JSONResponse(
            {"error": f"Vector search failed: {exc}"},
            status_code=503,
        )

    return JSONResponse(
        {
            "query": query,
            "chunks": [
                {
                    "source": c.source,
                    "chunk_index": c.chunk_index,
                    "text": c.text,
                    "distance": round(c.distance, 4),
                }
                for c in chunks
            ],
        }
    )


async def api_reset(request: Request) -> JSONResponse:
    runtime: AppRuntime = request.app.state.runtime
    runtime.reset_states()
    return JSONResponse({"status": "ok", "message": "Conversation state cleared."})


async def api_reindex(request: Request) -> JSONResponse:
    runtime: AppRuntime = request.app.state.runtime
    async with runtime.lock:
        try:
            count = await asyncio.to_thread(runtime.rag.ensure_indexed, True)
        except Exception as exc:
            return JSONResponse(
                {"error": f"Re-index failed: {exc}"},
                status_code=503,
            )
    return JSONResponse(
        {
            "status": "ok",
            "chunks_count": count,
            "docs": _list_docs_metadata(runtime.config.docs_dir),
        }
    )


async def api_read_doc(request: Request) -> JSONResponse:
    runtime: AppRuntime = request.app.state.runtime
    filename = request.path_params["filename"]
    try:
        target = _resolve_doc_path(runtime.config.docs_dir, filename)
    except PermissionError:
        return JSONResponse({"error": "Access denied."}, status_code=403)

    if not target.is_file():
        return JSONResponse({"error": f"Document not found: {filename}"}, status_code=404)

    try:
        content = await asyncio.to_thread(read_document_text, target)
    except Exception as exc:
        return JSONResponse({"error": f"Failed to read document: {exc}"}, status_code=500)

    return JSONResponse(
        {
            "name": filename,
            "size_bytes": target.stat().st_size,
            "content": content,
        }
    )


async def api_upload_doc(request: Request) -> JSONResponse:
    runtime: AppRuntime = request.app.state.runtime
    form = await request.form()
    upload = form.get("file")
    if upload is None or not hasattr(upload, "filename") or not upload.filename:
        return JSONResponse({"error": "No file provided."}, status_code=400)

    safe_name = Path(upload.filename).name
    ext = Path(safe_name).suffix.lower()
    if ext not in SUPPORTED_EXTENSIONS:
        return JSONResponse(
            {
                "error": (
                    f"Unsupported file type '{ext}'. "
                    f"Allowed: {', '.join(sorted(SUPPORTED_EXTENSIONS))}"
                )
            },
            status_code=400,
        )

    dest = runtime.config.docs_dir / safe_name
    data = await upload.read()
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(data)

    chunks_count = runtime.rag.store.count()
    reindex_error = None
    try:
        chunks_count = await asyncio.to_thread(runtime.rag.index_file, dest)
    except Exception as exc:
        reindex_error = str(exc)

    return JSONResponse(
        {
            "status": "ok",
            "filename": safe_name,
            "chunks_count": chunks_count,
            "docs": _list_docs_metadata(runtime.config.docs_dir),
            "reindex_error": reindex_error,
        },
        status_code=201,
    )


# ── Workflow Explorer endpoints ────────────────────────────────────────────────

async def api_workflow_config(request: Request) -> JSONResponse:
    """Return pipeline configuration for the Workflow Explorer."""
    runtime: AppRuntime = request.app.state.runtime
    cfg = runtime.config
    mcp_tools = (
        list(runtime.mcp_manager.registered_tool_names)
        if runtime.mcp_manager is not None else []
    )
    return JSONResponse({
        "chunk_size":   cfg.chunk_size,
        "overlap":      cfg.chunk_overlap,
        "top_k":        cfg.top_k,
        "chat_model":   cfg.ollama_chat_model,
        "embed_model":  cfg.ollama_embed_model,
        "docs_dir":     str(cfg.docs_dir),
        "persist_dir":  str(cfg.chroma_persist_dir),
        "tools":        mcp_tools,
        "chunks_count": runtime.rag.store.count(),
        "docs_count":   len(_list_docs_metadata(cfg.docs_dir)),
    })


async def api_workflow_chunks(request: Request) -> JSONResponse:
    """Return chunks for a given file (or all files up to limit)."""
    runtime: AppRuntime = request.app.state.runtime
    file_filter = request.query_params.get("file", "")
    limit = min(500, int(request.query_params.get("limit", "100")))

    try:
        raw = runtime.rag.store._collection.get(
            include=["documents", "metadatas"],
            limit=limit,
            where={"source": file_filter} if file_filter else None,
        )
    except Exception as exc:
        return JSONResponse({"error": str(exc)}, status_code=500)

    ids   = raw.get("ids", [])
    docs  = raw.get("documents", [])
    metas = raw.get("metadatas", [])

    chunks = []
    for i, (cid, text, meta) in enumerate(zip(ids, docs, metas)):
        chunks.append({
            "id":          cid,
            "text":        text,
            "source":      meta.get("source", ""),
            "chunk_index": meta.get("chunk_index", i),
        })

    return JSONResponse({"chunks": chunks, "total": len(chunks)})


async def api_workflow_embeddings(request: Request) -> JSONResponse:
    """Return sampled embedding vectors for the matrix / scatter views."""
    runtime: AppRuntime = request.app.state.runtime
    limit = min(500, int(request.query_params.get("limit", "200")))

    try:
        raw = runtime.rag.store._collection.get(
            include=["embeddings", "metadatas"],
            limit=limit,
        )
    except Exception as exc:
        return JSONResponse({"error": str(exc)}, status_code=500)

    ids   = raw.get("ids", [])
    vecs  = raw.get("embeddings") or []
    metas = raw.get("metadatas", [])

    total = runtime.rag.store.count()
    dims  = len(vecs[0]) if vecs else 0

    return JSONResponse({
        "vectors":  [list(v) for v in vecs],
        "ids":      ids,
        "metadata": [{"source": m.get("source",""), "chunk_index": m.get("chunk_index",0)} for m in metas],
        "shape":    [total, dims],
    })


async def api_workflow_projection(request: Request) -> JSONResponse:
    """Return 2-D PCA projection of sampled embeddings."""
    runtime: AppRuntime = request.app.state.runtime
    limit = min(500, int(request.query_params.get("limit", "300")))

    try:
        raw = runtime.rag.store._collection.get(
            include=["embeddings", "metadatas"],
            limit=limit,
        )
    except Exception as exc:
        return JSONResponse({"error": str(exc)}, status_code=500)

    vecs  = raw.get("embeddings") or []
    metas = raw.get("metadatas", [])
    if not vecs:
        return JSONResponse({"points": []})

    # Minimal in-process PCA (no numpy required — pure Python)
    # Centre
    n, d = len(vecs), len(vecs[0])
    mean = [sum(vecs[r][c] for r in range(n)) / n for c in range(d)]
    centred = [[vecs[r][c] - mean[c] for c in range(d)] for r in range(n)]

    # Power iteration for top-2 principal components
    import random
    random.seed(42)

    def _power_iter(mat, k=2, iters=20):
        n2, d2 = len(mat), len(mat[0])
        # Random init
        vv = [[random.gauss(0,1) for _ in range(d2)] for _ in range(k)]
        for _ in range(iters):
            # Project: W = mat @ vv^T  (n×k)
            W = [[sum(mat[r][c]*vv[j][c] for c in range(d2)) for j in range(k)] for r in range(n2)]
            # Update: vv = mat^T @ W  (k×d2)
            new_vv = [[sum(mat[r][c]*W[r][j] for r in range(n2)) for c in range(d2)] for j in range(k)]
            # Orthonormalise (Gram-Schmidt)
            out = []
            for j in range(k):
                vec = new_vv[j]
                for prev in out:
                    dot = sum(vec[c]*prev[c] for c in range(d2))
                    vec = [vec[c] - dot*prev[c] for c in range(d2)]
                norm = math.sqrt(sum(x*x for x in vec)) or 1e-9
                out.append([x/norm for x in vec])
            vv = out
        return vv

    try:
        comps = _power_iter(centred, k=2, iters=15)
        points = []
        for r, (row, meta) in enumerate(zip(centred, metas)):
            x = sum(row[c]*comps[0][c] for c in range(d))
            y = sum(row[c]*comps[1][c] for c in range(d))
            points.append({"x": round(x, 5), "y": round(y, 5), "source": meta.get("source","?"), "chunk_index": meta.get("chunk_index", r)})
    except Exception:
        points = []

    return JSONResponse({"points": points})


async def api_workflow_query_trace(request: Request) -> JSONResponse:
    """Embed a question, retrieve top-K, and return the assembled prompt."""
    runtime: AppRuntime = request.app.state.runtime
    try:
        payload = await request.json()
    except Exception:
        return JSONResponse({"error": "Invalid JSON"}, status_code=400)

    question = str(payload.get("question", "")).strip()
    top_k    = max(1, min(10, int(payload.get("top_k", runtime.config.top_k))))
    if not question:
        return JSONResponse({"error": "question required"}, status_code=400)

    try:
        chunks = await asyncio.to_thread(runtime.rag.retrieve, question, top_k)
    except Exception as exc:
        return JSONResponse({"error": str(exc)}, status_code=503)

    context_block = format_context(chunks)
    prompt = (
        f"Retrieved Local Document Context:\n{context_block}\n\n"
        f"User Question: {question}\n\n"
        "Answer using the retrieved context above, citing the relevant source filenames."
    )

    return JSONResponse({
        "question": question,
        "top_k":    top_k,
        "prompt":   prompt,
        "chunks":   [{"source": c.source, "chunk_index": c.chunk_index, "text": c.text[:200], "distance": round(c.distance, 4)} for c in chunks],
    })


async def api_workflow_tool(request: Request) -> JSONResponse:
    """Run one whitelisted MCP tool and return the result."""
    runtime: AppRuntime = request.app.state.runtime
    try:
        payload = await request.json()
    except Exception:
        return JSONResponse({"error": "Invalid JSON"}, status_code=400)

    tool_name = str(payload.get("tool", ""))
    args      = payload.get("args", {})

    ALLOWED = {"list_docs", "calculate", "get_current_datetime", "read_doc", "search_knowledge_base"}
    if tool_name not in ALLOWED:
        return JSONResponse({"error": f"Tool '{tool_name}' not allowed via this endpoint."}, status_code=403)

    try:
        from local_assistant.mcp.server import (
            list_docs, calculate, get_current_datetime, read_doc,
        )
        if tool_name == "list_docs":
            result = list_docs()
        elif tool_name == "get_current_datetime":
            result = get_current_datetime()
        elif tool_name == "calculate":
            expr = str(args.get("expression", "0"))
            result = calculate(expr)
        elif tool_name == "read_doc":
            filename = str(args.get("filename", ""))
            if not filename:
                return JSONResponse({"error": "filename required"}, status_code=400)
            result = read_doc(filename)
        elif tool_name == "search_knowledge_base":
            query = str(args.get("query", "")).strip()
            top_k = max(1, min(10, int(args.get("top_k", 3))))
            if not query:
                return JSONResponse({"error": "query required"}, status_code=400)
            chunks = await asyncio.to_thread(runtime.rag.retrieve, query, top_k)
            result = [{"source": c.source, "chunk_index": c.chunk_index, "text": c.text, "distance": round(c.distance, 4)} for c in chunks]
        else:
            result = None
    except Exception as exc:
        return JSONResponse({"error": str(exc)}, status_code=500)

    return JSONResponse({"tool": tool_name, "result": result})


async def api_workflow_record(request: Request) -> JSONResponse:
    """Return a real ChromaDB record for a given source file."""
    runtime: AppRuntime = request.app.state.runtime
    source = request.query_params.get("source", "")
    try:
        raw = runtime.rag.store._collection.get(
            include=["documents", "embeddings", "metadatas"],
            limit=1,
            where={"source": source} if source else None,
        )
        ids   = raw.get("ids", [])
        docs  = raw.get("documents", [])
        metas = raw.get("metadatas", [])
        vecs  = raw.get("embeddings") or []
        if not ids:
            return JSONResponse({"error": "No records found"}, status_code=404)
        vec_preview = list(vecs[0][:8]) + ["…"] if vecs and len(vecs[0]) > 8 else list(vecs[0]) if vecs else []
        return JSONResponse({
            "id":          ids[0],
            "document":    docs[0][:300] if docs else "",
            "embedding":   [round(float(v), 4) for v in (vecs[0][:8] if vecs else [])],
            "dims":        len(vecs[0]) if vecs else 0,
            "source":      metas[0].get("source", "") if metas else "",
            "chunk_index": metas[0].get("chunk_index", 0) if metas else 0,
        })
    except Exception as exc:
        return JSONResponse({"error": str(exc)}, status_code=500)


routes = [
    Route("/", serve_index, methods=["GET"]),
    Route("/api/status", api_status, methods=["GET"]),
    Route("/api/chat", api_chat, methods=["POST"]),
    Route("/api/chat/stream", api_chat_stream, methods=["POST"]),
    Route("/api/search", api_search, methods=["POST"]),
    Route("/api/reset", api_reset, methods=["POST"]),
    Route("/api/reindex", api_reindex, methods=["POST"]),
    Route("/api/docs/upload", api_upload_doc, methods=["POST"]),
    Route("/api/docs/{filename:path}", api_read_doc, methods=["GET"]),
    Route("/api/workflow/config", api_workflow_config, methods=["GET"]),
    Route("/api/workflow/chunks", api_workflow_chunks, methods=["GET"]),
    Route("/api/workflow/embeddings", api_workflow_embeddings, methods=["GET"]),
    Route("/api/workflow/projection", api_workflow_projection, methods=["GET"]),
    Route("/api/workflow/query-trace", api_workflow_query_trace, methods=["POST"]),
    Route("/api/workflow/tool", api_workflow_tool, methods=["POST"]),
    Route("/api/workflow/record", api_workflow_record, methods=["GET"]),
    Mount("/static", app=StaticFiles(directory=STATIC_DIR), name="static"),
    Mount("/", app=mcp_server.streamable_http_app()),
]

app = Starlette(routes=routes, lifespan=lifespan)


async def request_id_middleware(request: Request, call_next):
    token = REQUEST_ID_VAR.set(uuid.uuid4().hex[:8])
    try:
        return await call_next(request)
    finally:
        REQUEST_ID_VAR.reset(token)


app.add_middleware(BaseHTTPMiddleware, dispatch=request_id_middleware)

if __name__ == "__main__":
    import uvicorn

    uvicorn.run("web_app:app", host="127.0.0.1", port=8000, reload=False)
