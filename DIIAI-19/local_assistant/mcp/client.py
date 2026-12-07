"""MCP client lifecycle manager and AgentScope Toolkit registration."""

from __future__ import annotations

import shlex
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from agentscope.mcp import HttpMCPConfig, MCPClient, StdioMCPConfig
from agentscope.tool import ToolBase, Toolkit


@dataclass(frozen=True)
class MCPServerConfig:
    """Configuration for connecting to a stdio or HTTP MCP server."""

    name: str = "local-assistant-tools"
    command: str = sys.executable
    args: list[str] = field(
        default_factory=lambda: ["-m", "local_assistant.mcp.server"],
    )
    cwd: Path | None = None
    env: dict[str, str] | None = None
    url: str | None = None

    @classmethod
    def from_env(
        cls,
        project_dir: Path,
        docs_dir: Path,
        server_url: str | None = None,
        server_command: str | None = None,
        server_args: str | None = None,
    ) -> MCPServerConfig:
        """Build an MCPServerConfig from optional environment overrides."""
        if server_url:
            return cls(name="external-http-mcp", url=server_url)

        if server_command:
            parsed_args = shlex.split(server_args) if server_args else []
            return cls(
                name="external-stdio-mcp",
                command=server_command,
                args=parsed_args,
                cwd=project_dir,
            )

        return cls(
            name="local-assistant-tools",
            command=sys.executable,
            args=["-m", "local_assistant.mcp.server"],
            cwd=project_dir,
            env={"DOCS_DIR": str(docs_dir)},
        )


def build_mcp_client(config: MCPServerConfig) -> MCPClient:
    """Create an AgentScope MCPClient from an ``MCPServerConfig``."""
    if config.url:
        return MCPClient(
            name=config.name,
            is_stateful=False,
            mcp_config=HttpMCPConfig(url=config.url),
        )

    return MCPClient(
        name=config.name,
        is_stateful=True,
        mcp_config=StdioMCPConfig(
            command=config.command,
            args=config.args,
            cwd=str(config.cwd) if config.cwd else None,
            env=config.env,
        ),
    )


class MCPSessionManager:
    """Async context manager that connects MCP clients, registers tools, and closes cleanly."""

    def __init__(
        self,
        configs: list[MCPServerConfig],
        extra_tools: list[ToolBase] | None = None,
    ) -> None:
        self.configs = configs
        self.extra_tools = extra_tools or []
        self.clients: list[MCPClient] = []
        self.toolkit: Toolkit | None = None
        self.registered_tool_names: list[str] = []

    async def __aenter__(self) -> MCPSessionManager:
        connected: list[MCPClient] = []
        try:
            for cfg in self.configs:
                client = build_mcp_client(cfg)
                if client.is_stateful:
                    await client.connect()
                connected.append(client)
                tools = await client.list_tools()
                self.registered_tool_names.extend(tool.name for tool in tools)

            self.clients = connected
            self.toolkit = Toolkit(
                tools=self.extra_tools,
                mcps=self.clients,
            )
            return self
        except BaseException:
            await self._close_clients(connected)
            raise

    async def __aexit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:
        await self._close_clients(self.clients)
        self.clients = []

    @staticmethod
    async def _close_clients(clients: list[MCPClient]) -> None:
        """Close all connected stateful MCP clients in reverse order."""
        for client in reversed(clients):
            if client.is_stateful and client.is_connected:
                await client.close(ignore_errors=True)
