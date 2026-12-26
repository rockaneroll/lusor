[English](README.md) | **한국어**

# Microsoft Agent Framework (AutoGen) + Lusor

Microsoft Agent Framework / AutoGen의 `AssistantAgent`를 `StreamableHttpServerParams`(`https://mcp.lusor.ai/mcp`)와 함께 `McpWorkbench`를 통해 Lusor에 연결하고, `https://api.lusor.ai/v1/*`를 호출하는 `FunctionTool` 래퍼도 함께 사용합니다.

## 사전 준비

- Python 3.10 이상
- [app.lusor.ai](https://app.lusor.ai)의 **API keys**에서 발급받은 Lusor API 키
- **Phones**에 연결된 휴대폰: 직접 페어링한 iPhone 또는 Android 휴대폰, 또는 Lusor Cloud Phone
- OpenAI API 키(`OPENAI_API_KEY`)

## 설치 및 실행

```bash
pip install -e .
OPENAI_API_KEY="sk-..." LUSOR_API_KEY="lusor_..." python main.py
```

첫 번째 인자로 사용자 지정 작업을 전달하거나, `LUSOR_DEVICE_ID`를 설정해 특정 휴대폰을 대상으로 지정할 수 있습니다.

```bash
OPENAI_API_KEY="sk-..." LUSOR_API_KEY="lusor_..." python main.py "Read app://settings/general/about and report the device model."
```

## 포함된 도구

| 도구 | 엔드포인트 | 설명 |
| --- | --- | --- |
| `lusor_list_devices` | `GET /v1/devices` | 워크스페이스에 연결된 휴대폰 목록을 조회합니다. |
| `lusor_scrape` | `POST /v1/scrape`, `GET /v1/scrape/{id}` | 하나의 `app://` 화면 또는 웹 URL을 Markdown, JSON, 스크린샷으로 읽습니다. |
| `lusor_search` | `POST /v1/search`, `GET /v1/search/{id}` | 휴대폰에서 TikTok, Instagram, YouTube 동영상을 검색합니다. |
| `lusor_crawl` | `POST /v1/crawl`, `GET /v1/crawl/{id}` | `app://` 주소에서 시작해 모바일 앱 내부의 여러 페이지를 순회합니다. |
| `lusor_map` | `POST /v1/map` | Lusor 앱 인덱스에서 알려진 `app://` 화면 주소를 나열합니다. |
| `lusor_agent` | `POST /v1/agent`, `GET /v1/agent/{id}` | 휴대폰에서 자연어로 된 자율 작업을 실행합니다. |
| `lusor_interact` | `POST /v1/interact`, `POST /v1/interact/{id}`, `GET /v1/interact/{id}`, `POST /v1/interact/{id}/stop` | `prompt`, JavaScript `phone.*` `code`, 또는 0 기반 `direct` 액션으로 다중 턴 상호작용을 실행합니다. |

## 보안

- 기본 Base URL은 `https://api.lusor.ai`입니다. 사용자 지정 URL은 `https://`를 사용해야 하며, 루프백 호스트(`localhost`, `127.0.0.1`, `::1`)에서는 `http://`를 사용할 수 있습니다. 자격 증명, 쿼리 문자열, 프래그먼트는 포함할 수 없습니다.
- 리다이렉트가 비활성화되어(`follow_redirects=False`) `X-Api-Key`가 다른 출처로 전달되지 않습니다.
- API 키는 오류 메시지에서 마스킹되며 `repr()`과 `str()`에서도 제외됩니다.
- 직접 interact 액션은 0 기반 타깃 지정(`ref` + `seq`, 0 기반 `text`/`desc`/`res` 셀렉터, 또는 `x`/`y` 좌표)을 강제하며, 레거시 1 기반의 단독 `index` 탭은 HTTP 호출을 하기 전에 거부합니다.

## 테스트

```bash
pip install -e ".[dev]"
pytest
```

## 라이선스

MIT. [../LICENSE](../LICENSE)를 참고하세요.
