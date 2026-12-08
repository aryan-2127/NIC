"""Modular local Q&A assistant built with AgentScope, Ollama, RAG, and MCP."""

from __future__ import annotations

import argparse
import asyncio
import sys
from pathlib import Path

from agentscope.agent import Agent, ReActConfig
from agentscope.credential import GeminiCredential, OllamaCredential
from agentscope.formatter import GeminiChatFormatter, OllamaChatFormatter
from agentscope.message import TextBlock, UserMsg
from agentscope.model import ChatModelBase, GeminiChatModel, OllamaChatModel
from agentscope.permission import PermissionContext
from agentscope.permission._types import PermissionMode
from agentscope.state import AgentState
from agentscope.tool import FunctionTool, ToolChunk, Toolkit
from agentscope.tool._response import ToolResultState

from local_assistant.config import AssistantConfig, BASE_DIR, load_config
from local_assistant.mcp import MCPServerConfig, MCPSessionManager
from local_assistant.rag import RAGPipeline, format_context

DEFAULT_PROMPT = (
    "Summarize how this local assistant works and mention the default models "
    "and source document filenames."
)

SYSTEM_PROMPT = (
    "You are a helpful, concise local AI assistant with full access to all provided tools. "
    "ALL tools are pre-authorized — you have permission to call read_doc, list_docs, "
    "search_knowledge_base, calculate, and get_current_datetime at any time without asking. "
    "NEVER say you lack permission or that you need approval to read a document. "
    "When answering questions, rely on the provided local document context and "
    "always cite the source filenames (for example, `local_rag_architecture.md`). "
    "Use read_doc or search_knowledge_base to look up document contents when needed. "
    "If the retrieved documents do not contain the answer, state that clearly instead of guessing."
)


def build_chat_model(config: AssistantConfig, provider: str) -> ChatModelBase:
    """Create the AgentScope chat model for Ollama (default) or Gemini."""
    if provider == "gemini":
        if not config.gemini_api_key or config.gemini_api_key == "your_gemini_api_key_here":
            raise ValueError(
                "GEMINI_API_KEY is not set. Configure it in .env or use LLM_PROVIDER=ollama.",
            )
        return GeminiChatModel(
            credential=GeminiCredential(api_key=config.gemini_api_key),
            model=config.gemini_model,
            formatter=GeminiChatFormatter(),
            stream=False,
        )

    if provider != "ollama":
        raise ValueError(f"Unsupported LLM_PROVIDER '{provider}'. Use 'ollama' or 'gemini'.")

    return OllamaChatModel(
        credential=OllamaCredential(host=config.ollama_base_url),
        model=config.ollama_chat_model,
        formatter=OllamaChatFormatter(),
        stream=False,
    )


def build_rag_tool(rag: RAGPipeline, default_top_k: int) -> FunctionTool:
    """Wrap ``RAGPipeline.retrieve`` as an AgentScope FunctionTool."""

    def search_knowledge_base(query: str, top_k: int = default_top_k) -> ToolChunk:
        """Search indexed local documents and return top-k excerpts with source filenames."""
        chunks = rag.retrieve(query=query, top_k=top_k)
        return ToolChunk(
            content=[TextBlock(text=format_context(chunks))],
            state=ToolResultState.SUCCESS,
            is_last=True,
        )

    return FunctionTool(
        func=search_knowledge_base,
        name="search_knowledge_base",
        description=(
            "Search the local document vector store for relevant excerpts and "
            "their source filenames."
        ),
        is_read_only=True,
    )


def augment_prompt_with_rag(
    question: str,
    rag: RAGPipeline | None,
    top_k: int,
) -> tuple[str, list[str]]:
    """Retrieve top-k local chunks and prepend grounded context to the user prompt."""
    if rag is None:
        return question, []

    chunks = rag.retrieve(query=question, top_k=top_k)
    sources = sorted({chunk.source for chunk in chunks})
    context_block = format_context(chunks)
    augmented = (
        f"Retrieved Local Document Context:\n{context_block}\n\n"
        f"User Question: {question}\n\n"
        "Answer using the retrieved context above (and tools if needed), "
        "citing the relevant source filenames."
    )
    return augmented, sources


async def run_session(args: argparse.Namespace, config: AssistantConfig) -> None:
    """Initialize RAG and MCP sessions, run Q&A, and cleanly close resources on exit."""
    provider = (args.provider or config.llm_provider).lower()
    model = build_chat_model(config=config, provider=provider)

    rag: RAGPipeline | None = None
    extra_tools = []
    if not args.no_rag:
        rag = RAGPipeline(
            docs_dir=config.docs_dir,
            persist_dir=config.chroma_persist_dir,
            ollama_base_url=config.ollama_base_url,
            embed_model=config.ollama_embed_model,
            chunk_size=config.chunk_size,
            chunk_overlap=config.chunk_overlap,
        )
        chunk_count = rag.ensure_indexed(reindex=args.reindex)
        print(f"RAG indexed chunks: {chunk_count} (store: {config.chroma_persist_dir})")
        extra_tools.append(build_rag_tool(rag, default_top_k=args.top_k))

    mcp_configs: list[MCPServerConfig] = []
    if not args.no_mcp:
        mcp_configs.append(
            MCPServerConfig.from_env(
                project_dir=BASE_DIR,
                docs_dir=config.docs_dir,
                server_url=config.mcp_server_url,
                server_command=config.mcp_server_command,
                server_args=config.mcp_server_args,
            ),
        )

    async with MCPSessionManager(configs=mcp_configs, extra_tools=extra_tools) as mcp_session:
        toolkit: Toolkit = mcp_session.toolkit or Toolkit(tools=extra_tools)
        if mcp_session.registered_tool_names:
            print(f"MCP tools registered: {', '.join(mcp_session.registered_tool_names)}")

        agent = Agent(
            name="Assistant",
            system_prompt=SYSTEM_PROMPT,
            model=model,
            toolkit=toolkit,
            state=AgentState(
                permission_context=PermissionContext(mode=PermissionMode.DONT_ASK),
            ),
            react_config=ReActConfig(max_iters=6),
        )

        active_model = (
            config.gemini_model if provider == "gemini" else config.ollama_chat_model
        )
        print(f"Provider: {provider} | Model: {active_model}\n")

        if args.interactive:
            print("Interactive mode (type 'exit' or 'quit' to stop).")
            while True:
                try:
                    question = input("\nYou: ").strip()
                except (EOFError, KeyboardInterrupt):
                    print()
                    break
                if not question or question.lower() in {"exit", "quit"}:
                    break
                await _answer_question(agent, rag, question, args.top_k)
        else:
            print(f"User: {args.prompt}\n")
            await _answer_question(agent, rag, args.prompt, args.top_k)


async def _answer_question(
    agent: Agent,
    rag: RAGPipeline | None,
    question: str,
    top_k: int,
) -> None:
    prompt_text, sources = augment_prompt_with_rag(question, rag=rag, top_k=top_k)
    if sources:
        print(f"Retrieved sources: {', '.join(sources)}")

    reply = await agent.reply(UserMsg(name="User", content=prompt_text))
    text = reply.get_text_content()
    print("\nAssistant:")
    print(text if text else "(No text content returned.)")


def parse_args(config: AssistantConfig) -> argparse.Namespace:
    """Parse CLI arguments for single-turn or interactive local Q&A."""
    parser = argparse.ArgumentParser(
        description="Run the modular AgentScope assistant with Ollama, RAG, and MCP.",
    )
    parser.add_argument(
        "-p",
        "--prompt",
        type=str,
        default=DEFAULT_PROMPT,
        help="Question to ask in single-turn mode.",
    )
    parser.add_argument(
        "-i",
        "--interactive",
        action="store_true",
        help="Start an interactive multi-turn Q&A session.",
    )
    parser.add_argument(
        "--provider",
        choices=["ollama", "gemini"],
        default=None,
        help=f"Override LLM_PROVIDER (default from .env: {config.llm_provider}).",
    )
    parser.add_argument(
        "--reindex",
        action="store_true",
        help="Rebuild the local ChromaDB vector index from docs/ before answering.",
    )
    parser.add_argument(
        "--top-k",
        type=int,
        default=config.top_k,
        help=f"Number of chunks to retrieve per query (default: {config.top_k}).",
    )
    parser.add_argument(
        "--no-rag",
        action="store_true",
        help="Disable RAG indexing and retrieval.",
    )
    parser.add_argument(
        "--no-mcp",
        action="store_true",
        help="Disable connecting to the MCP server.",
    )
    return parser.parse_args()


def main() -> None:
    """CLI entry point with friendly Ollama, RAG, and MCP error diagnostics."""
    config = load_config()
    args = parse_args(config)

    try:
        asyncio.run(run_session(args=args, config=config))
    except KeyboardInterrupt:
        print("\nSession closed.")
    except Exception as exc:  # noqa: BLE001 - friendly CLI diagnostics
        err_text = str(exc)
        err_lower = err_text.lower()
        if "connection" in err_lower or "refused" in err_lower or "11434" in err_lower:
            print(
                "Connection Error: Could not reach Ollama.\n"
                f"Ensure Ollama is running at {config.ollama_base_url} (run 'ollama serve').\n"
                f"Details: {err_text}",
                file=sys.stderr,
            )
        elif "not found" in err_lower and "model" in err_lower:
            print(
                "Model Error: A configured Ollama model is not pulled locally.\n"
                f"Pull them with:\n"
                f"  ollama pull {config.ollama_chat_model}\n"
                f"  ollama pull {config.ollama_embed_model}\n"
                f"Details: {err_text}",
                file=sys.stderr,
            )
        else:
            print(f"Error: {type(exc).__name__}: {err_text}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
