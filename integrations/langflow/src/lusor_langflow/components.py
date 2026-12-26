from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any

import httpx

from lusor_langflow.client import (
    DEFAULT_TIMEOUT_SECONDS,
    LusorRestClient,
)

API_KEY_INFO = (
    "Lusor workspace API key sent in the X-Api-Key header. "
    "Provide it directly or select a Langflow LUSOR_API_KEY Global Variable."
)

try:
    from langflow.custom import Component  # type: ignore[import-not-found]
    from langflow.io import (  # type: ignore[import-not-found]
        BoolInput,
        DropdownInput,
        IntInput,
        MessageTextInput,
        Output,
        SecretStrInput,
        StrInput,
    )
    from langflow.schema import Data  # type: ignore[import-not-found]

    LANGFLOW_RUNTIME_AVAILABLE = True
except ImportError:  # pragma: no cover - fallback active when langflow is not installed
    LANGFLOW_RUNTIME_AVAILABLE = False

    @dataclass
    class _BaseInput:
        name: str
        display_name: str
        info: str = ""
        value: Any = None
        required: bool = False
        advanced: bool = False
        tool_mode: bool = False
        options: list[str] = field(default_factory=list)

    class SecretStrInput(_BaseInput):
        """Compatibility shim for langflow.io.SecretStrInput."""

    class StrInput(_BaseInput):
        """Compatibility shim for langflow.io.StrInput."""

    class MessageTextInput(_BaseInput):
        """Compatibility shim for langflow.io.MessageTextInput."""

    class IntInput(_BaseInput):
        """Compatibility shim for langflow.io.IntInput."""

    class BoolInput(_BaseInput):
        """Compatibility shim for langflow.io.BoolInput."""

    class DropdownInput(_BaseInput):
        """Compatibility shim for langflow.io.DropdownInput."""

    @dataclass
    class Output:
        display_name: str
        name: str
        method: str

    class Data:
        """Compatibility shim for langflow.schema.Data."""

        def __init__(self, data: dict[str, Any] | None = None, text: str | None = None) -> None:
            self.data: dict[str, Any] = data if data is not None else {}
            self.text: str = text if text is not None else ""

        def __repr__(self) -> str:
            return f"Data(data={self.data!r})"

    class Component:
        """Compatibility base class matching langflow.custom.Component."""

        display_name: str = ""
        description: str = ""
        icon: str = ""
        name: str = ""
        inputs: list[Any] = []
        outputs: list[Any] = []

        def __init__(self, **kwargs: Any) -> None:
            self.status: Any = None
            for inp in getattr(self, "inputs", []):
                setattr(self, inp.name, kwargs.get(inp.name, inp.value))
            for key, val in kwargs.items():
                if not hasattr(self, key):
                    setattr(self, key, val)


def _parse_optional_json(raw: Any, field_name: str) -> Any:
    if raw is None:
        return None
    if isinstance(raw, str):
        stripped = raw.strip()
        if not stripped:
            return None
        try:
            return json.loads(stripped)
        except json.JSONDecodeError as exc:
            raise ValueError(f"{field_name} must be valid JSON.") from exc
    return raw


def _parse_csv_or_json_list(raw: Any, field_name: str) -> list[str] | None:
    if raw is None:
        return None
    if isinstance(raw, list):
        return [str(item).strip() for item in raw if str(item).strip()]
    if isinstance(raw, str):
        stripped = raw.strip()
        if not stripped:
            return None
        if stripped.startswith("["):
            parsed = _parse_optional_json(stripped, field_name)
            if not isinstance(parsed, list):
                raise ValueError(f"{field_name} JSON value must be a list.")
            return [str(item).strip() for item in parsed if str(item).strip()]
        return [part.strip() for part in stripped.split(",") if part.strip()]
    raise ValueError(f"{field_name} must be a comma-separated string or list.")


class _LusorBaseComponent(Component):
    """Shared Lusor REST client wiring and secret redaction for Langflow components."""

    icon = "smartphone"
    tool_mode = True

    def __init__(
        self,
        *,
        transport: httpx.BaseTransport | None = None,
        sleep_fn: Any = None,
        monotonic_fn: Any = None,
        **kwargs: Any,
    ) -> None:
        super().__init__(**kwargs)
        self._transport = transport
        self._sleep_fn = sleep_fn
        self._monotonic_fn = monotonic_fn

    def __repr__(self) -> str:
        return f"{self.__class__.__name__}()"

    def __str__(self) -> str:
        return self.__repr__()

    def _build_client(self) -> LusorRestClient:
        kwargs: dict[str, Any] = {
            "api_key": getattr(self, "api_key", None),
            "base_url": None,
            "transport": self._transport,
        }
        if self._sleep_fn is not None:
            kwargs["sleep_fn"] = self._sleep_fn
        if self._monotonic_fn is not None:
            kwargs["monotonic_fn"] = self._monotonic_fn
        return LusorRestClient(**kwargs)


class LusorScrapeComponent(_LusorBaseComponent):
    display_name = "Lusor Scrape"
    description = (
        "Open an app:// screen or HTTPS URL on a real iPhone or Android phone and extract structured data, "
        "or check an existing scrape task by task ID."
    )
    name = "LusorScrape"

    inputs = [
        SecretStrInput(
            name="api_key",
            display_name="Lusor API Key",
            info=API_KEY_INFO,
            required=True,
        ),
        DropdownInput(
            name="operation",
            display_name="Operation",
            options=["scrape", "status"],
            value="scrape",
            advanced=True,
            tool_mode=True,
        ),
        MessageTextInput(
            name="task_id",
            display_name="Task ID",
            value="",
            info="Existing scrape task ID when Operation is status.",
            advanced=True,
            tool_mode=True,
        ),
        MessageTextInput(
            name="url",
            display_name="URL or App Address",
            info=(
                "Target app:// screen address (for example app://settings/general/about) or HTTPS URL. "
                "Required when Operation is scrape."
            ),
            required=False,
            tool_mode=True,
        ),
        StrInput(
            name="app",
            display_name="App",
            info="Optional app name, package ID, or bundle ID.",
            required=False,
            advanced=True,
            tool_mode=True,
        ),
        StrInput(
            name="formats_json",
            display_name="Formats (JSON)",
            info='Optional JSON array of formats such as ["markdown"] or [{"type":"json","schema":{}}].',
            advanced=True,
            tool_mode=True,
        ),
        DropdownInput(
            name="read_mode",
            display_name="Read Mode",
            options=["hybrid", "screen"],
            value="hybrid",
            advanced=True,
        ),
        StrInput(
            name="device",
            display_name="Device ID",
            info="Target phone ID. Optional when the workspace has one phone.",
            advanced=True,
            tool_mode=True,
        ),
        StrInput(
            name="workspace_id",
            display_name="Workspace ID",
            info="Optional workspace ID override.",
            advanced=True,
        ),
        BoolInput(
            name="wait",
            display_name="Wait for Completion",
            value=True,
            advanced=True,
        ),
        IntInput(
            name="timeout_seconds",
            display_name="Timeout Seconds",
            value=int(DEFAULT_TIMEOUT_SECONDS),
            advanced=True,
        ),
    ]

    outputs = [
        Output(display_name="Scrape Result", name="result", method="run_scrape"),
    ]

    def run_scrape(self) -> Data:
        operation = str(self.operation or "scrape").strip().lower()
        workspace_id = str(self.workspace_id).strip() if self.workspace_id else None
        timeout = float(self.timeout_seconds if self.timeout_seconds is not None else DEFAULT_TIMEOUT_SECONDS)

        with self._build_client() as client:
            if operation == "status":
                task_id = str(self.task_id or "").strip()
                if not task_id:
                    raise ValueError("task_id is required for scrape status.")
                result = client.scrape_status(
                    task_id,
                    wait=bool(self.wait),
                    timeout_seconds=timeout,
                    workspace_id=workspace_id,
                )
            elif operation == "scrape":
                url = str(self.url or "").strip()
                if not url:
                    raise ValueError("Enter a URL or app:// screen address to scrape.")
                payload: dict[str, Any] = {"url": url}
                if self.app:
                    payload["app"] = str(self.app).strip()
                formats = _parse_optional_json(self.formats_json, "formats_json")
                if formats is not None:
                    payload["formats"] = formats
                if self.read_mode:
                    payload["read"] = str(self.read_mode)
                if self.device:
                    payload["device"] = str(self.device).strip()
                if workspace_id:
                    payload["workspaceId"] = workspace_id
                result = client.scrape(
                    payload,
                    wait=bool(self.wait),
                    timeout_seconds=timeout,
                    workspace_id=workspace_id,
                )
            else:
                raise ValueError(f"Unsupported scrape operation {operation!r}.")
        self.status = result
        return Data(data=result)


class LusorSearchComponent(_LusorBaseComponent):
    display_name = "Lusor Search"
    description = (
        "Search TikTok, Instagram, or YouTube inside the real mobile app and extract video captions and transcripts, "
        "or check an existing search task by task ID."
    )
    name = "LusorSearch"

    inputs = [
        SecretStrInput(
            name="api_key",
            display_name="Lusor API Key",
            info=API_KEY_INFO,
            required=True,
        ),
        DropdownInput(
            name="operation",
            display_name="Operation",
            options=["search", "status"],
            value="search",
            advanced=True,
            tool_mode=True,
        ),
        MessageTextInput(
            name="task_id",
            display_name="Task ID",
            value="",
            info="Existing search task ID when Operation is status.",
            advanced=True,
            tool_mode=True,
        ),
        MessageTextInput(
            name="query",
            display_name="Search Query",
            info="Query to search inside the mobile video app. Required when Operation is search.",
            required=False,
            tool_mode=True,
        ),
        DropdownInput(
            name="app",
            display_name="App",
            options=["tiktok", "instagram", "youtube"],
            value="tiktok",
            required=False,
            tool_mode=True,
        ),
        IntInput(
            name="limit",
            display_name="Video Limit",
            value=3,
            advanced=True,
            tool_mode=True,
        ),
        StrInput(
            name="format_json",
            display_name="Format",
            info="Optional format string or JSON object.",
            advanced=True,
        ),
        DropdownInput(
            name="read_mode",
            display_name="Read Mode",
            options=["hybrid", "screen"],
            value="hybrid",
            advanced=True,
        ),
        StrInput(
            name="device",
            display_name="Device ID",
            advanced=True,
            tool_mode=True,
        ),
        StrInput(
            name="workspace_id",
            display_name="Workspace ID",
            advanced=True,
        ),
        BoolInput(
            name="wait",
            display_name="Wait for Completion",
            value=True,
            advanced=True,
        ),
        IntInput(
            name="timeout_seconds",
            display_name="Timeout Seconds",
            value=int(DEFAULT_TIMEOUT_SECONDS),
            advanced=True,
        ),
    ]

    outputs = [
        Output(display_name="Search Result", name="result", method="run_search"),
    ]

    def run_search(self) -> Data:
        operation = str(self.operation or "search").strip().lower()
        workspace_id = str(self.workspace_id).strip() if self.workspace_id else None
        timeout = float(self.timeout_seconds if self.timeout_seconds is not None else DEFAULT_TIMEOUT_SECONDS)

        with self._build_client() as client:
            if operation == "status":
                task_id = str(self.task_id or "").strip()
                if not task_id:
                    raise ValueError("task_id is required for search status.")
                result = client.search_status(
                    task_id,
                    wait=bool(self.wait),
                    timeout_seconds=timeout,
                    workspace_id=workspace_id,
                )
            elif operation == "search":
                query = str(self.query or "").strip()
                if not query:
                    raise ValueError("Enter a search query.")
                app = str(self.app or "").strip().lower()
                if app not in ("tiktok", "instagram", "youtube"):
                    raise ValueError(f"Choose an app from: tiktok, instagram, youtube; got {app!r}.")
                payload: dict[str, Any] = {
                    "query": query,
                    "app": app,
                }
                if self.limit is not None and int(self.limit) > 0:
                    payload["limit"] = int(self.limit)
                if self.format_json:
                    raw_fmt = str(self.format_json).strip()
                    payload["format"] = (
                        _parse_optional_json(raw_fmt, "format_json")
                        if raw_fmt.startswith("{")
                        else raw_fmt
                    )
                if self.read_mode:
                    payload["read"] = str(self.read_mode)
                if self.device:
                    payload["device"] = str(self.device).strip()
                if workspace_id:
                    payload["workspaceId"] = workspace_id
                result = client.search(
                    payload,
                    wait=bool(self.wait),
                    timeout_seconds=timeout,
                    workspace_id=workspace_id,
                )
            else:
                raise ValueError(f"Unsupported search operation {operation!r}.")
        self.status = result
        return Data(data=result)


class LusorInteractComponent(_LusorBaseComponent):
    display_name = "Lusor Interact"
    description = "Run multi-turn mobile interactions using prompt, code, or 0-based direct targeting (ref, selector, or x/y)."
    name = "LusorInteract"

    inputs = [
        SecretStrInput(
            name="api_key",
            display_name="Lusor API Key",
            info=API_KEY_INFO,
            required=True,
        ),
        DropdownInput(
            name="operation",
            display_name="Operation",
            options=["start", "continue", "status", "stop"],
            value="start",
            required=True,
            tool_mode=True,
        ),
        StrInput(
            name="task_id",
            display_name="Task ID",
            info="Required for continue, status, and stop operations.",
            advanced=True,
            tool_mode=True,
        ),
        StrInput(
            name="url",
            display_name="URL or App Address",
            info="Optional starting app:// address or URL.",
            advanced=True,
            tool_mode=True,
        ),
        StrInput(
            name="app",
            display_name="App",
            advanced=True,
            tool_mode=True,
        ),
        MessageTextInput(
            name="prompt",
            display_name="Prompt",
            info="Natural-language instruction for this turn.",
            tool_mode=True,
        ),
        StrInput(
            name="code",
            display_name="Code",
            info="JavaScript phone.* script for this turn.",
            advanced=True,
            tool_mode=True,
        ),
        StrInput(
            name="direct_json",
            display_name="Direct Actions (JSON)",
            info='JSON action object or array using 0-based refs ({ref, seq}), 0-based selectors ({text|desc|res, index}), or {x, y}.',
            advanced=True,
            tool_mode=True,
        ),
        DropdownInput(
            name="read_mode",
            display_name="Read Mode",
            options=["hybrid", "tree", "screen"],
            value="hybrid",
            advanced=True,
        ),
        StrInput(
            name="device",
            display_name="Device ID",
            advanced=True,
            tool_mode=True,
        ),
        StrInput(
            name="workspace_id",
            display_name="Workspace ID",
            advanced=True,
        ),
        BoolInput(
            name="wait",
            display_name="Wait for Completion",
            value=True,
            advanced=True,
        ),
        IntInput(
            name="timeout_seconds",
            display_name="Timeout Seconds",
            value=int(DEFAULT_TIMEOUT_SECONDS),
            advanced=True,
        ),
    ]

    outputs = [
        Output(display_name="Interact Result", name="result", method="run_interact"),
    ]

    def run_interact(self) -> Data:
        operation = (self.operation or "start").strip().lower()
        timeout = float(self.timeout_seconds if self.timeout_seconds is not None else DEFAULT_TIMEOUT_SECONDS)

        with self._build_client() as client:
            if operation == "status":
                if not self.task_id:
                    raise ValueError("task_id is required for interact status.")
                result = client.interact_status(self.task_id, workspace_id=self.workspace_id or None)
            elif operation == "stop":
                if not self.task_id:
                    raise ValueError("task_id is required for interact stop.")
                result = client.interact_stop(self.task_id)
            else:
                payload: dict[str, Any] = {}
                if self.prompt:
                    payload["prompt"] = self.prompt
                if self.code:
                    payload["code"] = self.code
                direct = _parse_optional_json(self.direct_json, "direct_json")
                if direct is not None:
                    payload["direct"] = direct
                if self.read_mode:
                    payload["read"] = self.read_mode
                if self.workspace_id:
                    payload["workspaceId"] = self.workspace_id

                if operation == "continue":
                    if not self.task_id:
                        raise ValueError("task_id is required for interact continue.")
                    result = client.interact_continue(
                        self.task_id,
                        payload,
                        wait=bool(self.wait),
                        timeout_seconds=timeout,
                        workspace_id=self.workspace_id or None,
                    )
                elif operation == "start":
                    if self.url:
                        payload["url"] = self.url
                    if self.app:
                        payload["app"] = self.app
                    if self.device:
                        payload["device"] = self.device
                    result = client.interact_start(
                        payload,
                        wait=bool(self.wait),
                        timeout_seconds=timeout,
                        workspace_id=self.workspace_id or None,
                    )
                else:
                    raise ValueError(f"Unsupported interact operation {operation!r}.")

        self.status = result
        return Data(data=result)


class LusorAgentComponent(_LusorBaseComponent):
    display_name = "Lusor Agent"
    description = "Run an autonomous mobile agent task on a real iPhone or Android phone, check status, or stop a session."
    name = "LusorAgent"

    inputs = [
        SecretStrInput(
            name="api_key",
            display_name="Lusor API Key",
            info=API_KEY_INFO,
            required=True,
        ),
        DropdownInput(
            name="operation",
            display_name="Operation",
            options=["run", "status", "stop"],
            value="run",
            advanced=True,
            tool_mode=True,
        ),
        StrInput(
            name="task_id",
            display_name="Task ID",
            info="Required for status and stop operations.",
            advanced=True,
            tool_mode=True,
        ),
        MessageTextInput(
            name="prompt",
            display_name="Task Prompt",
            info="Natural-language task instructions for the mobile agent.",
            tool_mode=True,
        ),
        StrInput(
            name="schema_json",
            display_name="Output Schema (JSON)",
            info="Optional JSON Schema object describing the structured output.",
            advanced=True,
            tool_mode=True,
        ),
        IntInput(
            name="max_credits",
            display_name="Max Credits",
            info="Optional credit cap for this agent run.",
            advanced=True,
        ),
        DropdownInput(
            name="read_mode",
            display_name="Read Mode",
            options=["hybrid", "tree", "screen"],
            value="hybrid",
            advanced=True,
        ),
        StrInput(
            name="device",
            display_name="Device ID",
            advanced=True,
            tool_mode=True,
        ),
        StrInput(
            name="workspace_id",
            display_name="Workspace ID",
            advanced=True,
        ),
        BoolInput(
            name="wait",
            display_name="Wait for Completion",
            value=True,
            advanced=True,
        ),
        IntInput(
            name="timeout_seconds",
            display_name="Timeout Seconds",
            value=int(DEFAULT_TIMEOUT_SECONDS),
            advanced=True,
        ),
    ]

    outputs = [
        Output(display_name="Agent Result", name="result", method="run_agent"),
    ]

    def run_agent(self) -> Data:
        operation = (self.operation or "run").strip().lower()
        timeout = float(self.timeout_seconds if self.timeout_seconds is not None else DEFAULT_TIMEOUT_SECONDS)

        with self._build_client() as client:
            if operation == "status":
                if not self.task_id:
                    raise ValueError("task_id is required for agent status.")
                result = client.agent_status(self.task_id, workspace_id=self.workspace_id or None)
            elif operation == "stop":
                if not self.task_id:
                    raise ValueError("task_id is required for stopping a session.")
                result = client.stop_session(self.task_id, workspace_id=self.workspace_id or None)
            elif operation == "run":
                if not self.prompt or not str(self.prompt).strip():
                    raise ValueError("prompt is required to run an agent task.")
                payload: dict[str, Any] = {"prompt": self.prompt}
                schema = _parse_optional_json(self.schema_json, "schema_json")
                if schema is not None:
                    payload["schema"] = schema
                if self.max_credits is not None and int(self.max_credits) > 0:
                    payload["maxCredits"] = int(self.max_credits)
                if self.read_mode:
                    payload["read"] = self.read_mode
                if self.device:
                    payload["device"] = self.device
                if self.workspace_id:
                    payload["workspaceId"] = self.workspace_id
                result = client.agent(
                    payload,
                    wait=bool(self.wait),
                    timeout_seconds=timeout,
                    workspace_id=self.workspace_id or None,
                )
            else:
                raise ValueError(f"Unsupported agent operation {operation!r}.")

        self.status = result
        return Data(data=result)


class LusorMapComponent(_LusorBaseComponent):
    display_name = "Lusor Map"
    description = "List known app:// screen addresses from the Lusor app index synchronously without touching a phone."
    name = "LusorMap"

    inputs = [
        SecretStrInput(
            name="api_key",
            display_name="Lusor API Key",
            info=API_KEY_INFO,
            required=True,
        ),
        MessageTextInput(
            name="url",
            display_name="App Address",
            info="Base app:// address (for example app://settings).",
            required=True,
            tool_mode=True,
        ),
        StrInput(
            name="search",
            display_name="Search Filter",
            info="Optional text filter for matching screen addresses.",
            advanced=True,
            tool_mode=True,
        ),
        IntInput(
            name="limit",
            display_name="Limit",
            value=50,
            advanced=True,
        ),
        StrInput(
            name="device",
            display_name="Device ID",
            advanced=True,
        ),
        StrInput(
            name="workspace_id",
            display_name="Workspace ID",
            advanced=True,
        ),
    ]

    outputs = [
        Output(display_name="Map Result", name="result", method="run_map"),
    ]

    def run_map(self) -> Data:
        payload: dict[str, Any] = {"url": self.url}
        if self.search:
            payload["search"] = self.search
        if self.limit is not None and int(self.limit) > 0:
            payload["limit"] = int(self.limit)
        if self.device:
            payload["device"] = self.device
        if self.workspace_id:
            payload["workspaceId"] = self.workspace_id

        with self._build_client() as client:
            result = client.map(payload)
        self.status = result
        return Data(data=result)


class LusorCrawlComponent(_LusorBaseComponent):
    display_name = "Lusor Crawl"
    description = "Walk multiple screens inside a mobile app from a starting app:// address."
    name = "LusorCrawl"

    inputs = [
        SecretStrInput(
            name="api_key",
            display_name="Lusor API Key",
            info=API_KEY_INFO,
            required=True,
        ),
        MessageTextInput(
            name="url",
            display_name="Starting App Address",
            info="Starting app:// address (for example app://settings).",
            required=True,
            tool_mode=True,
        ),
        IntInput(
            name="limit",
            display_name="Page Limit",
            value=10,
            advanced=True,
            tool_mode=True,
        ),
        IntInput(
            name="max_discovery_depth",
            display_name="Max Discovery Depth",
            advanced=True,
        ),
        StrInput(
            name="include_paths",
            display_name="Include Paths",
            info="Comma-separated list or JSON array of path patterns to include.",
            advanced=True,
        ),
        StrInput(
            name="exclude_paths",
            display_name="Exclude Paths",
            info="Comma-separated list or JSON array of path patterns to exclude.",
            advanced=True,
        ),
        BoolInput(
            name="halt_on_interruption",
            display_name="Halt on Interruption",
            value=False,
            advanced=True,
        ),
        DropdownInput(
            name="read_mode",
            display_name="Read Mode",
            options=["hybrid", "screen"],
            value="hybrid",
            advanced=True,
        ),
        StrInput(
            name="device",
            display_name="Device ID",
            advanced=True,
            tool_mode=True,
        ),
        StrInput(
            name="workspace_id",
            display_name="Workspace ID",
            advanced=True,
        ),
        BoolInput(
            name="wait",
            display_name="Wait for Completion",
            value=True,
            advanced=True,
        ),
        IntInput(
            name="timeout_seconds",
            display_name="Timeout Seconds",
            value=int(DEFAULT_TIMEOUT_SECONDS),
            advanced=True,
        ),
    ]

    outputs = [
        Output(display_name="Crawl Result", name="result", method="run_crawl"),
    ]

    def run_crawl(self) -> Data:
        payload: dict[str, Any] = {"url": self.url}
        if self.limit is not None and int(self.limit) > 0:
            payload["limit"] = int(self.limit)
        if self.max_discovery_depth is not None and int(self.max_discovery_depth) > 0:
            payload["maxDiscoveryDepth"] = int(self.max_discovery_depth)
        include_paths = _parse_csv_or_json_list(self.include_paths, "include_paths")
        if include_paths:
            payload["includePaths"] = include_paths
        exclude_paths = _parse_csv_or_json_list(self.exclude_paths, "exclude_paths")
        if exclude_paths:
            payload["excludePaths"] = exclude_paths
        if self.halt_on_interruption:
            payload["haltOnInterruption"] = True
        if self.read_mode:
            payload["read"] = self.read_mode
        if self.device:
            payload["device"] = self.device
        if self.workspace_id:
            payload["workspaceId"] = self.workspace_id

        with self._build_client() as client:
            result = client.crawl(
                payload,
                wait=bool(self.wait),
                timeout_seconds=float(
                    self.timeout_seconds if self.timeout_seconds is not None else DEFAULT_TIMEOUT_SECONDS
                ),
                workspace_id=self.workspace_id or None,
            )
        self.status = result
        return Data(data=result)
