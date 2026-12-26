# Examples

Minimal runnable TypeScript and Python examples for Lusor. Each folder is a standalone project using [`@lusor/sdk`](../packages/sdk) 2.1.0 (TypeScript) or `httpx` against `https://api.lusor.ai/v1` and remote MCP at `https://mcp.lusor.ai/mcp` (Python).

For complete real-app workflows with declared capabilities, pause gates, JSON Schemas, and verified sample outputs, see [`../kits/`](../kits/).

## TypeScript examples

| Example | What it does |
| --- | --- |
| [`run-agent`](run-agent) | Calls `lusor.agent()` to run a task on a phone, then prints the answer, credits used, and recording link. |
| [`structured-output`](structured-output) | Calls `lusor.agent({ schema })` and validates the returned JSON object against a typed domain parser. |
| [`direct-control`](direct-control) | Calls `lusor.interact()` with `direct` actions (`state` with `seq` and generational `e0..eN` refs, `tap` with `stale_ref` recovery, `screenshot`) followed by a `phone.*` code turn. |
| [`openai-agents-sdk`](openai-agents-sdk) | Connects an OpenAI Agents SDK `Agent` to `https://mcp.lusor.ai/mcp` over Streamable HTTP alongside a typed `@lusor/sdk` scrape tool. |
| [`claude-agent-sdk`](claude-agent-sdk) | Connects the Claude Agent SDK `query()` loop to `https://mcp.lusor.ai/mcp` alongside an in-process `@lusor/sdk` MCP tool. |
| [`mastra`](mastra) | Connects a Mastra `Agent` to `https://mcp.lusor.ai/mcp` via `@mastra/mcp` alongside a typed `@lusor/sdk` `createTool` action. |

## Python framework examples

| Example | What it does |
| --- | --- |
| [`pydantic-ai`](pydantic-ai) | Connects a PydanticAI `Agent` to `https://mcp.lusor.ai/mcp` over Streamable HTTP alongside direct Python tools for `/v1/*`. |
| [`google-adk`](google-adk) | Connects a Google ADK `Agent` via `McpToolset` and `StreamableHTTPConnectionParams` alongside direct Python function tools. |
| [`langgraph`](langgraph) | Builds a LangGraph `StateGraph` ReAct agent combining `@tool` wrappers with `langchain-mcp-adapters` Streamable HTTP. |
| [`llamaindex`](llamaindex) | Connects a LlamaIndex `FunctionAgent` via `BasicMCPClient` and `McpToolSpec` alongside a `LusorToolSpec` built on `FunctionTool`. |
| [`agno`](agno) | Connects an Agno `Agent` via `MCPTools` (`streamable-http`) alongside a `LusorTools` `Toolkit`. |
| [`aws-strands`](aws-strands) | Connects an AWS Strands `Agent` via `MCPClient` over Streamable HTTP alongside `@tool` wrappers. |
| [`microsoft-agent-framework`](microsoft-agent-framework) | Connects a Microsoft Agent Framework / AutoGen `AssistantAgent` via `McpWorkbench` (`StreamableHttpServerParams`) alongside `FunctionTool` wrappers. |

## Run one

You need Node 18.17 or later (for TypeScript examples) or Python 3.10 or later (for Python examples), a Lusor API key, and a connected phone.

1. Create an API key in the [Lusor app](https://app.lusor.ai) under **API keys**.
2. Add a phone under **Phones**: a Lusor Cloud Android, a Lusor Cloud iPhone, or your own paired iPhone or Android phone.
3. Run a TypeScript example:

```bash
cd run-agent
npm install
LUSOR_API_KEY="lusor_..." npm start
```

Or run a Python example and its unit tests:

```bash
cd pydantic-ai
pip install -e ".[dev]"
pytest
OPENAI_API_KEY="sk-..." LUSOR_API_KEY="lusor_..." python agent.py
```

Each example picks the first connected phone. Set `LUSOR_DEVICE_ID` to choose a specific phone from `lusor.devices.list()`.

Agent runs use credits, and on a Lusor Cloud Phone, runs and direct turns use phone minutes. See [Credits and minutes](https://docs.lusor.ai/billing/credits-and-minutes).
