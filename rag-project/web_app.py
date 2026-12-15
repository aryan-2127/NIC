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
from urllib.parse import urlparse

import json
import mimetypes

from agentscope.agent import Agent, ReActConfig
from agentscope.event import ReplyEndEvent, TextBlockDeltaEvent, TextBlockEndEvent
from agentscope.message import UserMsg
from agentscope.permission import PermissionContext
from agentscope.permission._types import PermissionMode
from agentscope.state import AgentState
from agentscope.tool import FunctionTool, Toolkit
from fastapi import Depends, FastAPI, HTTPException
from pydantic import BaseModel, Field
from starlette.applications import Starlette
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
from local_assistant.auth import AuthContext, User, get_current_user, require_roles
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
    if ext_url:
        parsed_mcp_url = urlparse(ext_url)
        if (
            parsed_mcp_url.hostname in {"127.0.0.1", "localhost", "0.0.0", "0.0.0.0", "::1"}
            and (parsed_mcp_url.port or 80) == 8000
        ):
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
    app.state.auth = AuthContext(config)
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


async def serve_login(_request: Request) -> FileResponse:
    """Serve the themed browser login screen."""
    return FileResponse(STATIC_DIR / "login.html")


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


async def _delete_document(runtime: AppRuntime, filename: str) -> JSONResponse:
    """Remove a document from disk and delete its matching vector records."""
    try:
        target = _resolve_doc_path(runtime.config.docs_dir, filename)
    except PermissionError:
        return JSONResponse({"error": "Access denied."}, status_code=403)
    if not target.is_file() or target.suffix.lower() not in SUPPORTED_EXTENSIONS:
        return JSONResponse({"error": "Document not found."}, status_code=404)
    source = target.relative_to(runtime.config.docs_dir.resolve()).as_posix()
    try:
        await asyncio.to_thread(runtime.rag.store.delete_source, source)
        target.unlink()
    except OSError as exc:
        logger.exception("Failed to remove document %s", source)
        return JSONResponse({"error": "Could not remove the document."}, status_code=500)
    except Exception as exc:
        logger.exception("Failed to remove indexed chunks for %s", source)
        return JSONResponse({"error": "Could not remove the document from the index."}, status_code=500)
    return JSONResponse(
        {
            "status": "deleted",
            "filename": source,
            "docs": _list_docs_metadata(runtime.config.docs_dir),
            "chunks_count": runtime.rag.store.count(),
        }
    )


async def api_read_original_doc(request: Request) -> FileResponse | JSONResponse:
    """Stream an allowed source file inline for the authenticated document viewer."""
    runtime: AppRuntime = request.app.state.runtime
    filename = request.path_params["filename"]
    try:
        target = _resolve_doc_path(runtime.config.docs_dir, filename)
    except PermissionError:
        return JSONResponse({"error": "Access denied."}, status_code=403)
    if not target.is_file() or target.suffix.lower() not in SUPPORTED_EXTENSIONS:
        return JSONResponse({"error": "Original document not found."}, status_code=404)
    media_type = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
    if target.suffix.lower() in {".txt", ".md"} and media_type == "application/octet-stream":
        media_type = "text/plain; charset=utf-8"
    return FileResponse(
        target,
        media_type=media_type,
        headers={"Content-Disposition": "inline"},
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


def _sample_balanced_indices(metadatas: list[dict[str, Any]], limit: int) -> list[int]:
    """Select up to ``limit`` indices evenly across all source documents."""
    total = len(metadatas)
    if total <= limit:
        return list(range(total))

    by_source: dict[str, list[int]] = {}
    for idx, meta in enumerate(metadatas):
        src = (meta or {}).get("source", "?")
        by_source.setdefault(src, []).append(idx)

    n_sources = max(1, len(by_source))
    base_quota = max(1, limit // n_sources)
    selected: list[int] = []
    leftovers: list[int] = []

    for src in sorted(by_source):
        idxs = by_source[src]
        if len(idxs) <= base_quota:
            selected.extend(idxs)
        else:
            step = len(idxs) / base_quota
            chosen_pos = {min(len(idxs) - 1, int(i * step)) for i in range(base_quota)}
            for pos, orig_idx in enumerate(idxs):
                if pos in chosen_pos:
                    selected.append(orig_idx)
                else:
                    leftovers.append(orig_idx)

    if len(selected) < limit and leftovers:
        need = limit - len(selected)
        step = max(1, len(leftovers) / need)
        for i in range(need):
            pos = min(len(leftovers) - 1, int(i * step))
            selected.append(leftovers[pos])

    selected_sorted = sorted(set(selected))[:limit]
    return selected_sorted


async def api_workflow_embeddings(request: Request) -> JSONResponse:
    """Return balanced sampled embedding vectors for the matrix views."""
    runtime: AppRuntime = request.app.state.runtime
    limit = max(1, min(500, int(request.query_params.get("limit", "200"))))

    try:
        meta_raw = runtime.rag.store._collection.get(include=["metadatas"])
        all_ids = meta_raw.get("ids", [])
        all_metas = meta_raw.get("metadatas") or []
        if not all_ids:
            return JSONResponse({"vectors": [], "ids": [], "metadata": [], "documents": [], "shape": [0, 0]})

        chosen = _sample_balanced_indices(all_metas, limit)
        sample_ids = [all_ids[i] for i in chosen]
        raw = runtime.rag.store._collection.get(
            ids=sample_ids,
            include=["embeddings", "metadatas", "documents"],
        )
    except Exception as exc:
        return JSONResponse({"error": str(exc)}, status_code=500)

    ids   = raw.get("ids", [])
    raw_vecs = raw.get("embeddings")
    vecs  = [] if raw_vecs is None else raw_vecs
    metas = raw.get("metadatas") or []
    docs  = raw.get("documents") or []

    total = runtime.rag.store.count()
    dims  = len(vecs[0]) if len(vecs) > 0 else 0

    return JSONResponse({
        "vectors":   [v.tolist() if hasattr(v, "tolist") else [float(x) for x in v] for v in vecs],
        "ids":       ids,
        "metadata":  [{"source": (m or {}).get("source", ""), "chunk_index": (m or {}).get("chunk_index", 0)} for m in metas],
        "documents": [(d or "")[:220] for d in docs],
        "shape":     [total, dims],
    })


async def api_workflow_projection(request: Request) -> JSONResponse:
    """Return 2-D PCA projection of balanced sampled embeddings."""
    runtime: AppRuntime = request.app.state.runtime
    limit = max(1, min(500, int(request.query_params.get("limit", "300"))))

    try:
        meta_raw = runtime.rag.store._collection.get(include=["metadatas"])
        all_ids = meta_raw.get("ids", [])
        all_metas = meta_raw.get("metadatas") or []
        if not all_ids:
            return JSONResponse({"points": [], "total_chunks": 0, "sources_count": 0, "variance_explained": [0, 0]})

        chosen = _sample_balanced_indices(all_metas, limit)
        sample_ids = [all_ids[i] for i in chosen]
        raw = runtime.rag.store._collection.get(
            ids=sample_ids,
            include=["embeddings", "metadatas", "documents"],
        )
    except Exception as exc:
        return JSONResponse({"error": str(exc)}, status_code=500)

    raw_vecs = raw.get("embeddings")
    vecs  = [] if raw_vecs is None else raw_vecs
    metas = raw.get("metadatas") or []
    docs  = raw.get("documents") or []
    if len(vecs) == 0:
        return JSONResponse({"points": [], "total_chunks": 0, "sources_count": 0, "variance_explained": [0, 0]})

    # Minimal in-process PCA (pure Python, deflated power iteration for top-2 PCs)
    n, d = len(vecs), len(vecs[0])
    mean = [sum(float(vecs[r][c]) for r in range(n)) / n for c in range(d)]
    centred = [[float(vecs[r][c]) - mean[c] for c in range(d)] for r in range(n)]
    total_var = sum(x * x for row in centred for x in row) / max(1, n)

    import random
    random.seed(42)

    def _top_pc(mat: list[list[float]], iters: int = 20) -> tuple[list[float], float]:
        d2 = len(mat[0])
        v = [random.gauss(0, 1) for _ in range(d2)]
        norm0 = math.sqrt(sum(x * x for x in v)) or 1e-9
        v = [x / norm0 for x in v]
        for _ in range(iters):
            proj = [sum(row[c] * v[c] for c in range(d2)) for row in mat]
            new_v = [0.0] * d2
            for r, p in enumerate(proj):
                row = mat[r]
                for c in range(d2):
                    new_v[c] += row[c] * p
            norm = math.sqrt(sum(x * x for x in new_v)) or 1e-9
            v = [x / norm for x in new_v]
        proj = [sum(row[c] * v[c] for c in range(d2)) for row in mat]
        eig_var = sum(p * p for p in proj) / max(1, len(mat))
        return v, eig_var

    try:
        pc1, var1 = _top_pc(centred, iters=20)
        # Deflate centred matrix along pc1 so pc2 is orthogonal and ordered by variance
        deflated = []
        for row in centred:
            dot = sum(row[c] * pc1[c] for c in range(d))
            deflated.append([row[c] - dot * pc1[c] for c in range(d)])
        pc2, var2 = _top_pc(deflated, iters=20)
        points = []
        for r, (row, meta) in enumerate(zip(centred, metas)):
            x = sum(row[c] * pc1[c] for c in range(d))
            y = sum(row[c] * pc2[c] for c in range(d))
            preview = (docs[r] if r < len(docs) and docs[r] else "").strip().replace("\n", " ")[:180]
            points.append({
                "x": round(x, 5),
                "y": round(y, 5),
                "source": (meta or {}).get("source", "?"),
                "chunk_index": (meta or {}).get("chunk_index", r),
                "preview": preview,
            })
        var_ratios = [
            round(var1 / total_var * 100, 1) if total_var > 0 else 0.0,
            round(var2 / total_var * 100, 1) if total_var > 0 else 0.0,
        ]
    except Exception:
        points = []
        var_ratios = [0.0, 0.0]

    return JSONResponse({
        "points": points,
        "total_chunks": runtime.rag.store.count(),
        "sources_count": len({p["source"] for p in points}),
        "variance_explained": var_ratios,
    })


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
        raw_vecs = raw.get("embeddings")
        vecs  = [] if raw_vecs is None else raw_vecs
        if not ids:
            return JSONResponse({"error": "No records found"}, status_code=404)
        first_vec = vecs[0] if len(vecs) > 0 else []
        return JSONResponse({
            "id":          ids[0],
            "document":    docs[0][:300] if docs else "",
            "embedding":   [round(float(v), 4) for v in first_vec[:8]],
            "dims":        len(first_vec),
            "source":      metas[0].get("source", "") if metas else "",
            "chunk_index": metas[0].get("chunk_index", 0) if metas else 0,
        })
    except Exception as exc:
        return JSONResponse({"error": str(exc)}, status_code=500)


class MCPStreamableHTTPEndpoint:
    """ASGI adapter for /mcp and /mcp/ that preserves MCP StreamableHTTP and adds a GET status view."""

    def __init__(self, mcp_http_app: Any) -> None:
        self._mcp_http_app = mcp_http_app

    async def __call__(self, scope: dict[str, Any], receive: Any, send: Any) -> None:
        if scope["type"] == "http" and scope.get("method") == "GET":
            headers = {
                k.decode("latin1").lower(): v.decode("latin1")
                for k, v in scope.get("headers", [])
            }
            accept = headers.get("accept", "").lower()
            has_session = "mcp-session-id" in headers
            if not has_session and "text/event-stream" not in accept:
                app_obj = scope.get("app")
                runtime: AppRuntime | None = getattr(getattr(app_obj, "state", None), "runtime", None)
                tools = (
                    list(runtime.mcp_manager.registered_tool_names)
                    if runtime is not None and runtime.mcp_manager is not None
                    else ["list_docs", "read_doc", "get_current_datetime", "calculate"]
                )
                payload = {
                    "name": mcp_server.name,
                    "protocol": "MCP Streamable HTTP",
                    "endpoint": "/mcp",
                    "status": "ready",
                    "docs_dir": str(runtime.config.docs_dir) if runtime is not None else None,
                    "tools": tools,
                    "hint": "Connect with an MCP Streamable HTTP client (POST /mcp with Accept: application/json, text/event-stream).",
                }
                resp = JSONResponse(payload)
                await resp(scope, receive, send)
                return

        # Normalize trailing slash (/mcp/ -> /mcp) so MCP clients never hit a 307 redirect.
        normalized_scope = dict(scope)
        if normalized_scope.get("path") == "/mcp/":
            normalized_scope["path"] = "/mcp"
            normalized_scope["raw_path"] = b"/mcp"
        await self._mcp_http_app(normalized_scope, receive, send)


_mcp_endpoint = MCPStreamableHTTPEndpoint(mcp_server.streamable_http_app())


routes = [
    Route("/", serve_index, methods=["GET"]),
    Route("/login", serve_login, methods=["GET"]),
    Route("/api/status", api_status, methods=["GET"]),
    Route("/api/chat", api_chat, methods=["POST"]),
    Route("/api/chat/stream", api_chat_stream, methods=["POST"]),
    Route("/api/search", api_search, methods=["POST"]),
    Route("/api/reset", api_reset, methods=["POST"]),
    Route("/api/reindex", api_reindex, methods=["POST"]),
    Route("/api/docs/upload", api_upload_doc, methods=["POST"]),
    Route("/api/docs-original/{filename:path}", api_read_original_doc, methods=["GET"]),
    Route("/api/docs/{filename:path}", api_read_doc, methods=["GET"]),
    Route("/api/workflow/config", api_workflow_config, methods=["GET"]),
    Route("/api/workflow/chunks", api_workflow_chunks, methods=["GET"]),
    Route("/api/workflow/embeddings", api_workflow_embeddings, methods=["GET"]),
    Route("/api/workflow/projection", api_workflow_projection, methods=["GET"]),
    Route("/api/workflow/query-trace", api_workflow_query_trace, methods=["POST"]),
    Route("/api/workflow/tool", api_workflow_tool, methods=["POST"]),
    Route("/api/workflow/record", api_workflow_record, methods=["GET"]),
    Route("/mcp", _mcp_endpoint, methods=["GET", "POST", "DELETE", "OPTIONS"]),
    Route("/mcp/", _mcp_endpoint, methods=["GET", "POST", "DELETE", "OPTIONS"]),
    Mount("/static", app=StaticFiles(directory=STATIC_DIR), name="static"),
]

app = FastAPI(
    title="Local RAG Studio API",
    description="Authenticated API for searching document passages indexed by Local RAG Studio.",
    version="1.0.0",
    lifespan=lifespan,
    openapi_tags=[
        {"name": "Auth", "description": "Credential exchange and bearer tokens."},
        {"name": "Document Search", "description": "Search indexed document passages."},
        {"name": "Knowledge Base", "description": "Admin-only document management."},
    ],
)


class LoginRequest(BaseModel):
    username: str = Field(min_length=1)
    password: str = Field(min_length=1)


class LoginResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    role: str
    expires_in: int


class DocumentSearchRequest(BaseModel):
    query: str = Field(min_length=1, description="Natural-language query for indexed documents")
    top_k: int | None = Field(default=None, ge=1, le=20)


class SearchResult(BaseModel):
    source: str
    chunk_index: int
    content: str
    distance: float
    similarity_score: float


class DocumentSearchResponse(BaseModel):
    query: str
    total_results: int
    latency_ms: float
    results: list[SearchResult]


class DocumentDeleteResponse(BaseModel):
    status: str
    filename: str
    docs: list[dict[str, Any]]
    chunks_count: int


@app.post(
    "/api/auth/login",
    response_model=LoginResponse,
    tags=["Auth"],
    summary="Exchange credentials for a JWT",
    responses={401: {"description": "Invalid username or password."}},
)
async def api_login(payload: LoginRequest, request: Request) -> LoginResponse:
    """Authenticate a configured user and issue a short-lived bearer token."""
    auth: AuthContext = request.app.state.auth
    user = auth.authenticate(payload.username, payload.password)
    if user is None:
        raise HTTPException(status_code=401, detail="Invalid username or password.")
    return LoginResponse(
        access_token=auth.create_access_token(user),
        role=user.role,
        expires_in=auth.expire_minutes * 60,
    )


@app.post(
    "/api/documents/search",
    response_model=DocumentSearchResponse,
    tags=["Document Search"],
    summary="Search indexed document passages",
    responses={
        401: {"description": "Missing, invalid, or expired bearer token."},
        403: {"description": "Authenticated account lacks the required role."},
        503: {"description": "The retrieval service is unavailable."},
    },
)
async def api_documents_search(
    payload: DocumentSearchRequest,
    request: Request,
    user: User = Depends(require_roles("user", "admin")),
) -> DocumentSearchResponse:
    """Return the nearest indexed chunks; does not expose direct filesystem access."""
    del user
    query = payload.query.strip()
    if not query:
        raise HTTPException(status_code=422, detail="Query cannot be empty.")
    runtime: AppRuntime = request.app.state.runtime
    top_k = payload.top_k or runtime.config.top_k
    started = time.perf_counter()
    try:
        chunks = await asyncio.to_thread(runtime.rag.retrieve, query, top_k)
    except Exception as exc:
        logger.exception("Document search API failed")
        raise HTTPException(status_code=503, detail="Document search is temporarily unavailable.") from exc
    results = [
        SearchResult(
            source=c.source,
            chunk_index=c.chunk_index,
            content=c.text,
            distance=c.distance,
            similarity_score=round(100 / (1 + c.distance * 0.5), 2),
        )
        for c in chunks
    ]
    return DocumentSearchResponse(
        query=query,
        total_results=len(results),
        latency_ms=round((time.perf_counter() - started) * 1000, 2),
        results=results,
    )


@app.delete(
    "/api/docs/{filename:path}",
    response_model=DocumentDeleteResponse,
    tags=["Knowledge Base"],
    summary="Remove a document and its indexed passages",
    responses={
        401: {"description": "Missing, invalid, or expired bearer token."},
        403: {"description": "Admin role required."},
        404: {"description": "Document not found."},
    },
)
async def api_documents_delete(
    filename: str,
    request: Request,
    user: User = Depends(require_roles("admin")),
) -> JSONResponse:
    """Delete one document from the knowledge base. Admin access is required."""
    del user
    return await _delete_document(request.app.state.runtime, filename)


class RequestIdMiddleware:
    """Pure ASGI middleware that binds a short request_id without buffering SSE/MCP streams."""

    def __init__(self, app: Any) -> None:
        self.app = app

    async def __call__(self, scope: dict[str, Any], receive: Any, send: Any) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        path = scope.get("path", "")
        if path.startswith("/api/") and path != "/api/auth/login":
            headers = {
                key.decode("latin1").lower(): value.decode("latin1")
                for key, value in scope.get("headers", [])
            }
            authorization = headers.get("authorization", "")
            scheme, _, token = authorization.partition(" ")
            try:
                if scheme.lower() != "bearer" or not token:
                    raise HTTPException(status_code=401, detail="Missing bearer token.")
                auth = getattr(app.state, "auth", None)
                if auth is None:
                    raise HTTPException(status_code=401, detail="Authentication is unavailable.")
                principal = auth.decode_access_token(token)
                admin_only = (
                    path in {"/api/reset", "/api/reindex", "/api/docs/upload"}
                    or (scope.get("method") == "DELETE" and path.startswith("/api/docs/"))
                )
                if admin_only and principal.role != "admin":
                    raise HTTPException(status_code=403, detail="Admin role required.")
            except HTTPException as exc:
                response = JSONResponse(
                    {"detail": exc.detail},
                    status_code=exc.status_code,
                    headers=exc.headers,
                )
                await response(scope, receive, send)
                return
        token = REQUEST_ID_VAR.set(uuid.uuid4().hex[:8])
        try:
            await self.app(scope, receive, send)
        finally:
            REQUEST_ID_VAR.reset(token)


app.router.routes.extend(routes)
app.add_middleware(RequestIdMiddleware)

if __name__ == "__main__":
    import uvicorn

    uvicorn.run("web_app:app", host="127.0.0.1", port=8000, reload=False)
