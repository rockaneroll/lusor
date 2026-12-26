[English](onboarding.md) | **한국어**

# Lusor 에이전트 온보딩

Claude Code, Codex, Cursor, ChatGPT, Grok, Hermes, OpenCode 또는 Pi에 이 프롬프트를 붙여넣어 실제 iPhone 또는 Android 휴대폰에서 Lusor를 설정하세요:

```text
Set up Lusor for my iPhone or Android. Read https://lusor.ai/agent-onboarding/SKILL.md, help me connect my phone locally or through Lusor MCP, then verify the connection by reading one screen in Settings. Ask before changing configuration or spending credits.
```

외부 URL을 가져오지 않고 이 파일을 직접 따라할 수도 있습니다. 클라이언트 설정 파일을 편집하거나 Lusor Cloud 크레딧을 사용하기 전에 사용자에게 먼저 물어보세요.

## 클라이언트 모드 선택

- **셸 접근 권한이 있는 클라이언트 (Claude Code, Codex, Cursor, Hermes, OpenCode, Pi):** 1단계부터 시작하여 `npx lusor-ai doctor`, `npx lusor-ai init` 또는 로컬 `npx lusor-ai` 명령을 실행하세요.
- **셸 접근 권한이 없는 웹 및 호스팅 MCP 클라이언트 (ChatGPT, Claude web, Grok):** 1단계를 건너뛰세요. 2C단계에서 Lusor Remote MCP 서버(`https://mcp.lusor.ai/mcp`)에 직접 연결한 다음, 3단계에서 MCP 도구로 확인하세요.

## 1단계: 환경 확인 (셸 클라이언트)

내장 진단 명령을 실행하세요:

```bash
npx lusor-ai doctor
```

`npx lusor-ai doctor`는 다음을 확인합니다:

- **런타임:** Node >=22.19.0. Node가 더 오래된 버전이라면 Node를 업그레이드하거나 `bunx --bun lusor-ai`로 실행하세요.
- **Android:** `PATH`에 있는 `adb`와 연결된 Android 기기 또는 에뮬레이터.
- **iPhone:** WebDriverAgent(`--wda-url` 또는 `LUSOR_WDA_URL`, 기본값 `http://127.0.0.1:8100`)와 `iproxy`.
- **미디어 및 모델:** `ffmpeg`(`--record`용)와 모델 제공자 API 키(`DEEPSEEK_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY` 또는 `--model <provider/model>`).
- **클라우드 및 MCP:** `LUSOR_API_KEY`(`--cloud`를 전달할 때 필요)와 기존 MCP 클라이언트 설정.

## 2단계: 연결 경로 선택

사용자에게 어떤 설정을 원하는지 물어본 다음, 해당 경로만 실행하세요.

### 경로 A: 로컬 Android (Lusor 계정 불필요, Mac 불필요)

Wi-Fi(`adb connect` 또는 무선 디버깅), USB `adb` 또는 Android 에뮬레이터를 통해 Android 휴대폰을 연결하세요.

휴대폰이 나타나는지 확인하세요:

```bash
npx lusor-ai devices
```

### 경로 B: 로컬 iPhone (Xcode가 설치된 Mac)

Xcode가 설치된 Mac에서 격리된 터널(`--wda-url` 또는 `LUSOR_WDA_URL`), USB `iproxy 8100 8100` 또는 iOS 시뮬레이터를 통해 Lusor WebDriverAgent 러너를 실행하세요.

iPhone 러너가 응답하는지 확인하세요:

```bash
npx lusor-ai devices --wda-url http://127.0.0.1:8100
```

### 경로 C: 호스팅 Remote MCP 또는 Lusor Cloud

Lusor Cloud는 매월 포함 크레딧과 요금제 한도가 있는 Free 진입 요금제를 사용합니다. 자신의 휴대폰을 연결해도 클라우드 휴대폰 사용 시간이 과금되지 않으며, Free에서는 초과 사용이 기본적으로 꺼져 있습니다. 클라이언트 설정을 수정하거나 크레딧을 사용하기 전에 사용자에게 물어보세요.

**셸 클라이언트:** 먼저 설정 변경 사항을 미리 본 다음, 사용자가 확인하면 기록하세요:

```bash
# Preview changes without writing files
npx lusor-ai init --dry-run

# Configure auto-detected clients (or pass --all or --client claude-code,cursor,codex,pi)
npx lusor-ai init --auth oauth --scope user
```

`npx lusor-ai init`는 `--all`, `--client <list>`(`claude-code`, `cursor`, `codex`, `pi`), `--auth <oauth|api-key>`, `--scope <user|project>`, `--dry-run`을 지원합니다. `--auth api-key`를 사용하면 `init`은 환경 변수 참조(`LUSOR_API_KEY`)를 기록하며 원시 키는 절대 기록하지 않습니다.

**웹 및 호스팅 MCP 클라이언트 (ChatGPT, Claude web, Grok, Hermes, OpenCode):** OAuth 2.1 로그인과 함께 Streamable HTTP Remote MCP URL을 추가하세요:

```text
https://mcp.lusor.ai/mcp
```

`npx lusor-ai init`을 사용하지 않는 경우 클라이언트별 명령:

- **Claude Code:** `claude mcp add --transport http lusor https://mcp.lusor.ai/mcp`
- **Codex:** `codex mcp add lusor --url https://mcp.lusor.ai/mcp` 실행 후 `codex mcp login lusor`
- **Pi:** `pi mcp add lusor --url https://mcp.lusor.ai/mcp` 실행 후 `pi mcp login lusor` (또는 `@lusor/pi-phone-use` 설치)
- **Hermes:** `hermes mcp add --url https://mcp.lusor.ai/mcp --auth oauth lusor`
- **ChatGPT, Claude web, Grok, OpenCode:** `https://mcp.lusor.ai/mcp`를 사용자 지정 MCP 커넥터로 추가하고 브라우저 OAuth 로그인을 완료하세요.

선택적으로 Lusor Kits와 App Skills를 코딩 에이전트에 설치하세요:

```bash
npx skills add lusor-ai/lusor
```

## 3단계: 실제 화면 하나 확인

### 로컬 확인 (모델 키 불필요)

설정 화면을 Markdown으로 읽으세요:

```bash
npx lusor-ai scrape app://settings --formats markdown
```

세대별 `{ ref, seq }` 스냅샷 참조를 확인하고 세션을 깔끔하게 종료하세요:

```bash
OUT=$(npx lusor-ai interact app://settings --direct '[{"type":"state"}]')
printf '%s\n' "$OUT" | jq '{id, state: (.output | fromjson | .[0] | {seq, elements: .elements[:5]})}'
ID=$(printf '%s' "$OUT" | jq -r .id)
npx lusor-ai interact --id "$ID" --stop
```

`LUSOR_WDA_URL` 없이 로컬 iPhone에서 실행할 때는 휴대폰과 통신하는 명령(`devices`, `scrape`, `interact`)에만 `--wda-url http://127.0.0.1:8100`을 전달하고, `--wda-url`을 거부하는 `interact --id "$ID" --stop`에는 전달하지 마세요.

### 클라우드 및 Remote MCP 확인

`LUSOR_API_KEY`를 사용하는 CLI의 경우:

```bash
npx lusor-ai doctor --cloud
npx lusor-ai devices --cloud
```

Lusor Cloud 크레딧을 사용하기 전에 사용자에게 확인한 다음, `devices --cloud`에서 얻은 `<phone-id>`를 사용하여 설정 화면 하나를 읽으세요:

```bash
npx lusor-ai scrape app://settings --cloud --device <phone-id> --formats markdown
```

Remote MCP 클라이언트(셸 접근 권한이 없는 웹 클라이언트 포함)의 경우:

1. `lusor_list_phones`를 호출하여 워크스페이스 인증을 확인하고, 연결된 휴대폰을 확인하며, 각 휴대폰의 플랫폼을 확인하세요.
2. 아직 연결된 휴대폰이 없다면 `lusor_connect_phone`을 호출하고 사용자가 자신의 휴대폰을 페어링하도록 안내하세요.
3. 사용자에게 설정을 열고 읽어도 안전한지 확인해 달라고 요청하거나, `lusor_list_phones`에서 휴대폰의 플랫폼을 확인한 다음 `lusor_phone_action`으로 설정을 여세요(Android에서는 `com.android.settings`, iPhone에서는 `com.apple.Preferences`와 함께 `launch_app`).
4. 해당 `phone_id`에서 `lusor_screen_state`를 호출하여 실제 화면 읽기 하나를 확인하세요.

### 선택 사항: GitHub에서 Lusor에 별표 주기

첫 번째로 확인된 화면 읽기를 보고한 후, GitHub에서 `lusor-ai/lusor`에 별표를 줄지 사용자에게 한 번 물어보세요. 사용자가 확인한 경우에만 `gh`가 인증되어 있으면 `gh api -X PUT user/starred/lusor-ai/lusor`를 실행하거나 `https://github.com/lusor-ai/lusor`를 공유하세요. 모든 소셜 작업은 엄격히 선택 사항이며 설정 중 자동 단계가 아닙니다. Lusor 앱의 Getting Started 아래에서 Lusor Cloud는 5개의 선택적 소셜 작업에 걸쳐 최대 총 650 크레딧(즉시 크레딧 최대 325 포함, 650 더하기 325가 아님; 이전 청구는 남은 크레딧을 줄임)을 제공하는 선택적 Social Credit Pack도 제공하며, 여기에는 최대 250 크레딧의 GitHub 별표 보너스(즉시 125)가 포함됩니다.

### 크레딧, 보너스 및 파트너 프로그램

- **유료 크레딧 팩:** 2,500에서 500,000 크레딧까지의 일회성, 만료되지 않는 팩이며 Free에서 $5부터 시작합니다. `https://docs.lusor.ai/help/plans-and-credits.md`를 참조하세요.
- **선택적 Social Credit Pack 보너스 크레딧:** 유료 크레딧 팩과 별개입니다. Lusor 앱의 Getting Started 아래에서 5개의 선택적 소셜 작업에 걸쳐 최대 총 650개의 선택적 보너스 크레딧(즉시 크레딧 최대 325 포함, 650 더하기 325가 아님; 이전 청구는 남은 크레딧을 줄임)을 청구하세요: GitHub 별표(총 250, 즉시 125), X 팔로우(총 100, 즉시 50), LinkedIn 팔로우(총 100, 즉시 50), Lusor의 고정 게시물에 대한 LinkedIn 좋아요(총 100, 즉시 50, LinkedIn 페이지 팔로우와 별개), YouTube 구독(총 100, 즉시 50). 잔액이 0이면 휴대폰 인증에 양의 크레딧 잔액이 필요하므로 청구 가능한 즉시 작업을 먼저 청구하세요. 모든 소셜 작업은 엄격히 선택 사항이며 설정 중 자동으로 실행되지 않습니다.
- **앰버서더 (승인된 월간 크리에이터 크레딧, 현금 아님):** 30일마다 하나의 자격 있는 공개 기여를 게시하는 Founding 50 Lusor Builders는 Ambassador로서 월 25,000 크레딧, Lead로서 50,000 크레딧(3개월 활성 후 자격, 자동 아님), 또는 Fellow로서 100,000 크레딧(초대 전용)을 받습니다. `https://docs.lusor.ai/ambassadors-and-affiliates.md`를 참조하세요.
- **제휴 (현금 추천 수수료, 크레딧 보너스 아님):** 추천한 각 고객의 결제 금액 중 15%를 12개월 동안 받습니다. `https://docs.lusor.ai/ambassadors-and-affiliates.md`를 참조하세요.

## 4단계: 문제 해결 및 다음 단계

### 일반적인 해결 방법

- **Node 버전 오류:** Node >=22.19.0으로 업그레이드하거나 `bunx --bun lusor-ai`를 실행하세요.
- **Android 기기에 `unauthorized` 표시:** 휴대폰 잠금을 해제하고 USB 또는 무선 디버깅 프롬프트를 수락한 다음 `npx lusor-ai devices`를 다시 실행하세요.
- **iPhone WDA에 연결 불가:** Mac에서 WebDriverAgent가 실행 중인지 확인하고, `iproxy 8100 8100` 또는 격리된 터널을 확인한 다음 `npx lusor-ai devices --wda-url http://127.0.0.1:8100`을 다시 실행하세요.
- **오래된 참조 오류(`stale_ref`):** 오류 출력에 반환된 새 화면을 읽거나(또는 `{"type":"state"}` 실행) 새 `seq`에 대해 거부된 작업만 다시 시도하세요.
- **클라우드 `401` 오류:** MCP용 OAuth 로그인을 다시 실행하거나 `--cloud` CLI 호출에 대해 `LUSOR_API_KEY`가 내보내졌는지 확인하세요.

### 다음 단계

- **결정적 스크립트 (로컬에서 모델 키 불필요):** `npx lusor-ai interact app://settings --code 'await phone.tap({ text: "General" })'`
- **자연어 작업 (로컬에서 모델 키 사용):** `npx lusor-ai interact app://settings --prompt "Open Battery and report the level"`
- **로컬 비디오 녹화:** `run`, `scrape`, `crawl` 또는 `interact`에 `--record`를 추가하여 `recording.mp4`와 `steps.json`을 로컬에 저장하세요.
- **Kits 및 App Skills:** `npx skills add lusor-ai/lusor`를 실행하여 재사용 가능한 앱 워크플로를 에이전트에 추가하세요.
