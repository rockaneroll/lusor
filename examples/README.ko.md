[English](README.md) | **한국어**

# 예제

Lusor를 위한 최소 실행 가능한 TypeScript 및 Python 예제입니다. 각 폴더는 독립 실행형 프로젝트이며, TypeScript 예제는 [`@lusor/sdk`](../packages/sdk) 2.1.0을 사용하고 Python 예제는 `https://api.lusor.ai/v1`에 대한 `httpx`와 `https://mcp.lusor.ai/mcp`의 원격 MCP를 사용합니다.

선언된 기능, 일시정지 게이트, JSON 스키마, 검증된 샘플 출력을 포함한 완전한 실제 앱 워크플로는 [`../kits/`](../kits/)를 참고하세요.

## TypeScript 예제

| 예제 | 수행 내용 |
| --- | --- |
| [`run-agent`](run-agent/README.ko.md) | `lusor.agent()`를 호출해 휴대폰에서 작업을 실행한 다음, 답변, 사용된 크레딧, 녹화 링크를 출력합니다. |
| [`structured-output`](structured-output/README.ko.md) | `lusor.agent({ schema })`를 호출하고 반환된 JSON 객체를 타입이 지정된 도메인 파서로 검증합니다. |
| [`direct-control`](direct-control/README.ko.md) | `direct` 액션(`seq`와 세대별 `e0..eN` 참조가 있는 `state`, `stale_ref` 복구가 있는 `tap`, `screenshot`)으로 `lusor.interact()`를 호출한 다음 `phone.*` 코드 턴을 실행합니다. |
| [`openai-agents-sdk`](openai-agents-sdk/README.ko.md) | OpenAI Agents SDK `Agent`를 Streamable HTTP를 통해 `https://mcp.lusor.ai/mcp`에 연결하고, 타입이 지정된 `@lusor/sdk` 스크래핑 도구를 함께 사용합니다. |
| [`claude-agent-sdk`](claude-agent-sdk/README.ko.md) | Claude Agent SDK `query()` 루프를 `https://mcp.lusor.ai/mcp`에 연결하고, 프로세스 내 `@lusor/sdk` MCP 도구를 함께 사용합니다. |
| [`mastra`](mastra/README.ko.md) | Mastra `Agent`를 `@mastra/mcp`를 통해 `https://mcp.lusor.ai/mcp`에 연결하고, 타입이 지정된 `@lusor/sdk` `createTool` 액션을 함께 사용합니다. |

## Python 프레임워크 예제

| 예제 | 수행 내용 |
| --- | --- |
| [`pydantic-ai`](pydantic-ai/README.ko.md) | PydanticAI `Agent`를 Streamable HTTP를 통해 `https://mcp.lusor.ai/mcp`에 연결하고, `/v1/*`용 직접 Python 도구를 함께 사용합니다. |
| [`google-adk`](google-adk/README.ko.md) | Google ADK `Agent`를 `McpToolset` 및 `StreamableHTTPConnectionParams`를 통해 연결하고, 직접 Python 함수 도구를 함께 사용합니다. |
| [`langgraph`](langgraph/README.ko.md) | `@tool` 래퍼와 `langchain-mcp-adapters` Streamable HTTP를 결합한 LangGraph `StateGraph` ReAct 에이전트를 구성합니다. |
| [`llamaindex`](llamaindex/README.ko.md) | LlamaIndex `FunctionAgent`를 `BasicMCPClient` 및 `McpToolSpec`을 통해 연결하고, `FunctionTool` 기반의 `LusorToolSpec`을 함께 사용합니다. |
| [`agno`](agno/README.ko.md) | Agno `Agent`를 `MCPTools`(`streamable-http`)를 통해 연결하고, `LusorTools` `Toolkit`을 함께 사용합니다. |
| [`aws-strands`](aws-strands/README.ko.md) | AWS Strands `Agent`를 Streamable HTTP를 통해 `MCPClient`로 연결하고, `@tool` 래퍼를 함께 사용합니다. |
| [`microsoft-agent-framework`](microsoft-agent-framework/README.ko.md) | Microsoft Agent Framework / AutoGen `AssistantAgent`를 `McpWorkbench`(`StreamableHttpServerParams`)를 통해 연결하고, `FunctionTool` 래퍼를 함께 사용합니다. |

## 예제 하나 실행하기

TypeScript 예제에는 Node 18.17 이상, Python 예제에는 Python 3.10 이상이 필요하며, Lusor API 키와 연결된 휴대폰이 필요합니다.

1. [Lusor 앱](https://app.lusor.ai)의 **API keys**에서 API 키를 생성합니다.
2. **Phones**에서 휴대폰을 추가합니다: Lusor Cloud Android, Lusor Cloud iPhone, 또는 직접 페어링한 iPhone이나 Android 휴대폰.
3. TypeScript 예제를 실행합니다:

```bash
cd run-agent
npm install
LUSOR_API_KEY="lusor_..." npm start
```

또는 Python 예제와 단위 테스트를 실행합니다:

```bash
cd pydantic-ai
pip install -e ".[dev]"
pytest
OPENAI_API_KEY="sk-..." LUSOR_API_KEY="lusor_..." python agent.py
```

각 예제는 첫 번째로 연결된 휴대폰을 선택합니다. `lusor.devices.list()`에서 특정 휴대폰을 선택하려면 `LUSOR_DEVICE_ID`를 설정하세요.

에이전트 실행에는 크레딧이 사용되며, Lusor Cloud Phone에서는 실행과 직접 턴에 휴대폰 사용 시간(분)이 사용됩니다. [크레딧과 사용 시간(분)](https://docs.lusor.ai/billing/credits-and-minutes)을 참고하세요.
