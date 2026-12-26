[![Lusor demo: turn mobile apps into agent-ready data and act on a real iPhone](.github/assets/lusor-demo.gif)](https://github.com/user-attachments/assets/de5c5705-5ec2-48ab-b1e8-5ccf006c7cf6) <!-- gif-preview -->

<p align="center">
  <a href="https://docs.lusor.ai"><img src="https://img.shields.io/badge/docs-docs.lusor.ai-111111" alt="Docs"></a>
  <a href="https://www.npmjs.com/package/@lusor/sdk"><img src="https://img.shields.io/npm/v/@lusor/sdk?color=111111&label=%40lusor%2Fsdk" alt="@lusor/sdk on npm"></a>
  <a href="https://www.npmjs.com/package/lusor-ai"><img src="https://img.shields.io/npm/v/lusor-ai?color=111111&label=lusor-ai" alt="lusor-ai on npm"></a>
  <a href="NOTICE"><img src="https://img.shields.io/badge/license-MIT-111111" alt="MIT license"></a>
  <a href="https://github.com/lusor-ai/lusor"><img src="https://img.shields.io/github/stars/lusor-ai/lusor?style=flat&color=111111" alt="GitHub stars"></a>
</p>

<p align="center">
  <a href="https://x.com/lusor_ai"><img src="https://img.shields.io/badge/Follow%20on%20X-000000?style=for-the-badge&logo=x&logoColor=white" alt="Follow on X"></a>
  <a href="https://discord.gg/9tET4gQPV4"><img src="https://img.shields.io/badge/Join%20the%20Discord-5865F2?style=for-the-badge&logo=discord&logoColor=white" alt="Join the Discord"></a>
</p>

[Deutsch](https://zdoc.app/de/lusor-ai/lusor) | 
[English](README.md) | 
[Español](https://zdoc.app/es/lusor-ai/lusor) | 
[Français](https://zdoc.app/fr/lusor-ai/lusor) | 
[日本語](https://zdoc.app/ja/lusor-ai/lusor) | 
**한국어** | 
[Português](https://zdoc.app/pt/lusor-ai/lusor) | 
[Русский](https://zdoc.app/ru/lusor-ai/lusor) | 
[中文](https://zdoc.app/zh/lusor-ai/lusor)

**Claude, ChatGPT, Cursor, Codex, Grok, Hermes, Pi에서, 또는 `@lusor/sdk`와 `npx lusor-ai` 코드로 실제 iPhone과 Android 앱을 제어하세요.** 시뮬레이터는 직접 만든 앱을 테스트합니다. Lusor는 사람들이 실제로 사용하는 앱을 실행합니다. iOS 시뮬레이터는 직접 컴파일한 앱만 실행하며 App Store 설치나 로그인된 사용자 상태를 갖지 않습니다. Lusor는 본인 폰이나 클라우드의 Lusor Phone에서 실제 iOS와 Android 앱을 스크랩하고 크롤링하며 조작합니다. 흐름이 정해진 작업은 결정적 `phone.*` 스크립트로 실행하고, 화면이 바뀌면 AI 에이전트로 폴백하며, Android Chrome에는 CDP로 Playwright를 직접 연결할 수 있습니다.

| 시작 방법 | 명령어 또는 URL |
| --- | --- |
| 로컬 CLI | `npx lusor-ai` |
| Remote MCP | `https://mcp.lusor.ai/mcp` |
| Kits 및 App Skills | `npx skills add lusor-ai/lusor` |

- **로컬 Android CLI.** Mac이나 Lusor 계정 없이 Wi-Fi (`adb connect` 또는 무선 디버깅), USB `adb`, Android 에뮬레이터에서 `npx lusor-ai`를 실행합니다.
- **로컬 iPhone CLI.** iPhone에서 `npx lusor-ai`를 로컬로 실행하려면 Mac과 Xcode에서 Lusor WebDriverAgent 러너를 실행해 격리 터널 (`--wda-url`), USB `iproxy`, 또는 iOS 시뮬레이터로 연결합니다.
- **iOS 27 개인 iPhone 페어링.** TestFlight 베타 앱으로 컴퓨터 없이 Wi-Fi로 iPhone을 페어링하며 Lusor 계정이 필요합니다. iOS 17부터 26까지는 Lusor for Mac으로 페어링합니다.
- **Lusor Cloud 폰.** 호스팅된 Cloud Android 폰(대당 월 $40)은 로컬 하드웨어가 필요 없으며 Lusor 계정과 플랜이 필요합니다.
- **옵트인 로컬 녹화.** 로컬 CLI 실행은 `--record`를 전달할 때만 영상을 녹화하며 `recording.mp4`와 `steps.json`을 내 컴퓨터에 저장합니다.
- **AndroidWorld 벤치마크.** 2026년 11월 9일 프로덕션 Lusor 빌드는 Mobilerun 채점기 기준 AndroidWorld 116/116, Google 원본 채점기 기준 114/116을 기록했으며 작업당 중앙값 48.2초, 전체 모델 비용 $2.95를 달성했습니다. [AndroidWorld 결과](https://lusor.ai/benchmarks/androidworld)를 참고하세요. 이 저장소의 오픈소스 CLI와 로컬 러너는 별도로 벤치마크하지 않았습니다.

[문서](https://docs.lusor.ai) · [llms.txt](https://docs.lusor.ai/llms.txt) · [다른 도구와의 비교](#다른-도구와의-비교)

새 릴리스 소식을 받으려면 이 저장소에 Star를 눌러 두세요.

## AI 에이전트로 설정하기 (프롬프트 1개)

Claude Code, Codex, Cursor, ChatGPT, Grok, Hermes, OpenCode, 또는 Pi에 다음 프롬프트를 붙여 넣으세요.

```text
내 iPhone 또는 Android에 Lusor를 설정해 줘. https://lusor.ai/agent-onboarding/SKILL.md 문서를 읽고, 로컬 CLI 또는 Lusor MCP로 폰을 연결하는 과정을 안내한 다음, 설정(Settings) 화면을 한 번 읽어 연결을 확인해 줘. 설정을 바꾸거나 크레딧을 쓰기 전에는 먼저 물어봐 줘.
```

전체 안내: [onboarding.ko.md](onboarding.ko.md) · [lusor.ai/agent-onboarding/SKILL.md](https://lusor.ai/agent-onboarding/SKILL.md)

## Pi 기반 아키텍처

Lusor는 [Pi](https://pi.dev) 코딩 에이전트 런타임 (`@earendil-works/pi-coding-agent`) 위에서 동작합니다. 하나의 공유 `InteractEngine` 코어가 코딩 에이전트, `@lusor/sdk`, `npx lusor-ai`를 결정적 `phone.*` 스크립트, 세대별 `{ ref, seq }` 스냅샷 참조, 실제 Android 및 iPhone 드라이버와 연결합니다. 아키텍처 설명은 [lusor.ai/blog/built-on-pi](https://lusor.ai/blog/built-on-pi)에서 읽을 수 있습니다.

```text
코딩 에이전트 / @lusor/sdk / npx lusor-ai
  -> Pi 에이전트 루프 + InteractEngine 코어
  -> phone.* 코드 + 세대별 { ref, seq } 스냅샷 참조
  -> Android 드라이버 (Wi-Fi, USB, 에뮬레이터) | iPhone 드라이버 (격리 터널 WDA, USB, 시뮬레이터)
  -> 또는 Lusor Cloud (호스팅 Android/iPhone, Vault, SMS/Mail, Lusor Internet)
```

## 본인 폰에서 빠르게 시작하기 (회원가입 불필요)

Lusor 계정 없이 실제 폰에서 Lusor를 로컬로 실행합니다. 로컬 제어는 Android의 Wi-Fi (`adb connect` 및 무선 디버깅), USB `adb`, Android 에뮬레이터와 iPhone의 격리 터널 WebDriverAgent (`--wda-url`, 예: 암호화된 CoreDevice 터널 또는 SSH 루프백 포워딩), USB `iproxy`, iOS 시뮬레이터에서 동작합니다.

```bash
# 1. 연결된 Android 폰과 iPhone WDA 러너 목록 조회
npx lusor-ai devices

# 2. 모델 키 없이 앱 화면을 Markdown으로 읽기
npx lusor-ai scrape app://settings --formats markdown

# 3. 세대별 { ref, seq } 스냅샷 참조로 화면을 읽고 요소 탭하기
ID=$(npx lusor-ai interact app://settings --direct '[{"type":"state"}]' | jq -r .id)
npx lusor-ai interact --id "$ID" --direct '{"type":"tap","ref":"e2","seq":1}' --formats markdown
npx lusor-ai interact --id "$ID" --stop
```

`npx lusor-ai devices` 출력 예시:

```json
[
  {
    "serial": "emulator-5554",
    "state": "device",
    "model": "sdk_gphone64_arm64",
    "product": "sdk_gphone64_arm64",
    "device": "emu64a"
  }
]
```

`npx lusor-ai scrape app://settings --formats markdown` 출력 예시:

```json
{
  "status": "completed",
  "markdown": "# Settings\n- **Network & internet**: Mobile, Wi-Fi, hotspot\n- **Connected devices**: Bluetooth, pairing\n- **Apps**: Assistant, recent apps, default apps\n- **Battery**: 100%\n- **Display & touch**: Dark theme, font size, brightness",
  "metadata": {
    "url": "app://settings",
    "sourceURL": "app://settings",
    "title": "Settings",
    "app": "com.android.settings",
    "screensRead": 2,
    "reachedEnd": true,
    "durationMs": 4120
  },
  "error": null
}
```

### 코딩 에이전트에 Lusor 추가하기

한 번의 명령으로 모든 Lusor Kits와 App Skills를 코딩 에이전트에 설치합니다.

```bash
npx skills add lusor-ai/lusor
```

`https://mcp.lusor.ai/mcp`의 Lusor MCP 서버를 통해 폰을 AI 앱에 연결하거나(Lusor 계정으로 로그인하므로 AI 앱은 키를 보지 않습니다), [`packages/pi`](packages/pi)에서 MIT 라이선스 Pi 확장 `@lusor/pi-phone-use`를 설치하세요.

| 앱 | Lusor 추가 방법 |
| --- | --- |
| [Claude Code](https://docs.lusor.ai/connect/claude) | `claude mcp add --transport http lusor https://mcp.lusor.ai/mcp` |
| [Codex](https://docs.lusor.ai/connect/codex) | `codex mcp add lusor --url https://mcp.lusor.ai/mcp` 실행 후 `codex mcp login lusor` |
| [Pi](https://docs.lusor.ai/connect/pi) | `pi mcp add lusor --url https://mcp.lusor.ai/mcp` 실행 후 `pi mcp login lusor` (또는 `@lusor/pi-phone-use`) |
| [Hermes](https://docs.lusor.ai/connect/hermes) | `hermes mcp add --url https://mcp.lusor.ai/mcp --auth oauth lusor` |
| [Cursor](https://docs.lusor.ai/connect/cursor) | [Cursor에 Lusor 추가](cursor://anysphere.cursor-deeplink/mcp/install?name=lusor&config=eyJ1cmwiOiJodHRwczovL21jcC5sdXNvci5haS9tY3AifQ==) |
| [Claude](https://docs.lusor.ai/connect/claude), [ChatGPT](https://docs.lusor.ai/connect/chatgpt), [Grok](https://docs.lusor.ai/connect/grok) | `https://mcp.lusor.ai/mcp`로 커스텀 커넥터 추가 |

문서를 직접 읽는 코딩 에이전트에는 [docs.lusor.ai/llms.txt](https://docs.lusor.ai/llms.txt)와 [AI 에이전트용 문서](https://docs.lusor.ai/connect/for-agents)를 안내하세요.

---

## Lusor Kits와 App Skills

이 저장소는 모바일 자동화 지식을 두 개의 MIT 라이선스 레이어로 나눕니다.

- **App Skills ([`skills/`](skills)).** 한 앱 안에서 조작 요소가 어디에 있는지, 어떤 단계가 동작하는지, 어떤 함정을 피해야 하는지를 에이전트에 알려주는 간결한 앱별 내비게이션 매뉴얼입니다.
- **Lusor Kits ([`kits/`](kits)).** 결정적 `phone.*` 스크립트, 화면이 달라졌을 때의 Pi 에이전트 폴백, 선언된 기능 권한과 일시정지 게이트, JSON Schema (`output.schema.json`), 검증된 실제 폰 출력 (`sample-output.json`)을 묶은 실행 가능한 결과 중심 작업입니다.

한국어 스킬을 한 언어 복사본으로 깔끔하게 설치하려면 `lusor-ai` CLI를 실행하세요.

```bash
npx lusor-ai skills install --lang ko
```

### 제공되는 Kits

| Kit | 권한 | 일시정지 게이트 | 반환 결과 |
| --- | --- | --- | --- |
| [`mobile-qa-checkout`](kits/mobile-qa-checkout) | `read`, `act` | 명시적 요청 없이는 Finish를 탭하기 전 Checkout Overview에서 멈춤 | 품목 목록, 상품 소계, 세금, 주문 총액, `finishVisible`, `finishTapped` |
| [`amazon-price-compare`](kits/amazon-price-compare) | `read` | 읽기 전용. 명시적 요청 없이는 장바구니 담기나 주문을 하지 않음 | Buy Box 가격, 정가, 평점, 리뷰 수, 순위가 매겨진 신품/중고 오퍼 |
| [`airbnb-stay-finder`](kits/airbnb-stay-finder) | `read` | 읽기 전용. 명시적 요청 없이는 예약하거나 호스트에게 메시지를 보내지 않음 | 1박 상한가 이하의 순위별 숙소 목록, 표시 총액 및 1박 가격 |
| [`tiktok-video-research`](kits/tiktok-video-research) | `read` | 읽기 전용. 명시적 요청 없이는 좋아요, 댓글, 팔로우를 하지 않음 | 크리에이터 표시 이름, 캡션, 반응 수치, 광고 여부, 구조화된 요약 |
| [`authenticated-purchase`](kits/authenticated-purchase) | `read`, `act`, `transact` | 주문 전 프롬프트 기반 사람 승인 체크포인트 (`awaiting_human`)에서 멈추며, `approve` 전송 전 러너가 `MAX_TOTAL_USD`를 검증함. Vault 비밀 값은 모델에 전달되지 않음 | 영수증 요약, 상품 가격, 세금, 총액, 승인 상태, 녹화 참조 |

### `@lusor/sdk` 2.1.0을 사용한 단계적 실행

결정적 `phone.*` 코드와 세대별 `{ ref, seq }` 스냅샷 참조로 빠르게 시작합니다. 단계 도중 화면이 바뀌면 `StaleRefError`가 오래된 탭을 중단해 스크립트가 `phone.snapshot()`을 다시 읽도록 합니다. 스크립트가 처리할 수 있는 범위를 넘어 레이아웃이 바뀌면 같은 작업 ID의 활성 세션을 Pi 에이전트로 바로 넘깁니다.

```ts
import Lusor from "@lusor/sdk";

const lusor = new Lusor({ apiKey: process.env.LUSOR_API_KEY! });

const checkoutSchema = {
  type: "object",
  properties: {
    status: { type: "string" },
    itemTotalUsd: { type: "number" },
    taxUsd: { type: "number" },
    totalUsd: { type: "number" },
    finishVisible: { type: "boolean" },
    finishTapped: { type: "boolean" },
  },
  required: ["status", "itemTotalUsd", "taxUsd", "totalUsd", "finishVisible", "finishTapped"],
};

const code = `
  const labelOf = (el) => String(el.text || el.desc || "");
  async function tapRef(pattern) {
    const snap = await phone.snapshot();
    const target = snap.elements.find((el) => pattern.test(labelOf(el)));
    if (!target?.ref) throw new Error("Missing element: " + pattern);
    try {
      await phone.tap({ ref: target.ref, seq: snap.seq });
    } catch (err) {
      if (!String(err?.message ?? "").startsWith("StaleRefError:")) throw err;
      const fresh = await phone.snapshot();
      const updated = fresh.elements.find((el) => pattern.test(labelOf(el)));
      if (!updated?.ref) throw err;
      await phone.tap({ ref: updated.ref, seq: fresh.seq });
    }
  }
  await tapRef(/add to cart/i);
  await tapRef(/cart/i);
  await tapRef(/checkout/i);
  const overview = await phone.snapshot();
  const finishVisible = overview.elements.some((el) => /finish/i.test(labelOf(el)));
  return JSON.stringify({ status: finishVisible ? "passed_to_overview" : "failed", finishVisible, finishTapped: false });
`;

const turn = await lusor.interact("app://com.swaglabsmobileapp", {
  freshLaunch: true,
  code,
  formats: ["markdown"],
});

try {
  let scriptResult: { status?: string } | null = null;
  if (typeof turn.output === "string") {
    try {
      scriptResult = JSON.parse(turn.output) as { status?: string };
    } catch {
      scriptResult = null;
    }
  }

  if (!turn.success || turn.status !== "completed" || scriptResult?.status !== "passed_to_overview") {
    const fallback = await lusor.interact(turn.id, {
      prompt: "Continue to Checkout Overview, read item totals and tax, and stop before tapping Finish.",
      formats: [{ type: "json", schema: checkoutSchema }],
    });
    console.log(fallback.data?.json);
  } else {
    console.log(scriptResult);
  }
} finally {
  await lusor.stopInteraction(turn.id).catch(() => undefined);
}
```

Overview에 도달하기 전 Swag Labs 결제 정보를 입력하는 전체 [`mobile-qa-checkout`](kits/mobile-qa-checkout) Kit 러너의 검증된 출력은 [`kits/mobile-qa-checkout/sample-output.json`](kits/mobile-qa-checkout/sample-output.json)에 있습니다.

```json
{
  "status": "passed_to_overview",
  "app": "com.swaglabsmobileapp",
  "items": [
    {
      "name": "Sauce Labs Backpack",
      "unitPriceUsd": 29.99,
      "quantity": 1
    },
    {
      "name": "Sauce Labs Bike Light",
      "unitPriceUsd": 9.99,
      "quantity": 1
    }
  ],
  "itemTotalUsd": 39.98,
  "taxUsd": 3.2,
  "totalUsd": 43.18,
  "finishVisible": true,
  "finishTapped": false,
  "fallbackUsed": false
}
```

---

## 실제 폰 데모 더 보기

아래 편집된 iPhone 클립은 원본 실행에서 정제한 단계 발췌본과 별도의 예시 Kit 출력을 함께 제공합니다. `--record`로 로컬 실행하면 작업 기록이 `recording.mp4` 옆에 `steps.json`으로 저장됩니다.

### TikTok 스타트업 마케팅 검색

Lusor가 TikTok에서 스타트업 마케팅 팁을 검색하고 영상을 시청합니다.

https://github.com/user-attachments/assets/9ab62e8a-730e-4e4d-b339-a67a0677f424

[Kit 러너](kits/tiktok-video-research/run.ts) · [예시 Kit 출력](kits/tiktok-video-research/sample-output.json) · [정제된 실행 단계](kits/tiktok-video-research/sample-steps.json)

### Airbnb 리스본 알파마 숙소 검색

Lusor가 4배속으로 리스본 알파마 지역의 1박 $180 이하 Airbnb 숙소를 검색합니다. 별도 Kit 예시는 $120 상한을 사용합니다.

https://github.com/user-attachments/assets/d912aba7-9e8c-4021-989f-c1b9d491700b

[Kit 러너](kits/airbnb-stay-finder/run.ts) · [예시 Kit 출력](kits/airbnb-stay-finder/sample-output.json) · [정제된 실행 단계](kits/airbnb-stay-finder/sample-steps.json)

---

## 왜 Lusor인가

- **AndroidWorld 116/116.** 20개 Android 앱에 걸친 116개 작업으로 구성된 Google Research 벤치마크를 Mobilerun의 포크 채점기로 채점한 결과입니다. 이 수치는 2026년 11월 9일 프로덕션 Lusor 빌드에서 측정했으며, 이 저장소의 오픈소스 CLI와 로컬 러너는 별도로 벤치마크하지 않았습니다. [결과 보기](https://lusor.ai/benchmarks/androidworld)
- **작업당 중앙값 48.2초, 116개 전체 작업 모델 비용 $2.95.** 보조 검사 비용을 포함해 2026년 11월 9일 전체 프로덕션 실행에서 측정한 모델 비용입니다.
- **본인 폰 또는 클라우드 폰.** 본인 Android나 iPhone에서 실행하거나 클라우드에 호스팅된 Lusor Phone을 프로비저닝할 수 있습니다.
- **결정적 스크립트와 에이전트 폴백의 결합.** 화면이 예측 가능할 때는 세대별 `{ ref, seq }` 참조를 쓰는 `phone.*` 코드 턴을 실행하고, 앱 화면이 달라지면 Pi 에이전트 턴으로 전환합니다.
- **7개 AI 앱을 한 번에 연결.** MCP로 Claude, ChatGPT, Cursor, Codex, Grok, Hermes, Pi를 연결하거나 `npx skills add lusor-ai/lusor`로 Kits와 App Skills를 설치합니다.

---

## 다른 도구와의 비교

| 프레임워크 | 에이전트 런타임 및 결정적 SDK | 플랫 `phone.*` 스크립트 및 참조 (Android + iOS) | 앱 데이터 및 영상 추출 | 주 용도 |
| --- | --- | --- | --- | --- |
| **Lusor** | 지원. Pi 런타임 (`ExtensionFactory` + `codemode` 도구)과 `@lusor/pi-phone-use`, 같은 `InteractEngine` 위의 결정적 `--code` / `--direct` 및 `@lusor/sdk`. | 지원. Android와 iOS 모두에서 플랫 `phone.snapshot()`, `phone.tap()`, `phone.type()`, `phone.press()`, `phone.back()`, `phone.open()`과 `{ text | desc | id }` 선택자 및 `StaleRefError` 기반 세대별 `{ ref, seq }` 제공. | 지원. 로컬 `scrape`, `crawl`, `--formats video` (iPhone ReplayKit H.264 및 앱 오디오, Android 영상 클립). `--cloud` (Lusor Cloud)에서는 활성화된 워크스페이스에 `map`과 호스팅 영상 앱 `search()` 추가. | 모바일 앱 데이터 추출 및 폐쇄 루프 에이전트 자동화 |
| **Callstack `agent-device`** | 미지원. 에이전트 런타임이나 codemode 없는 디바이스 드라이버 CLI, MCP 서버, Node 클라이언트. `.ad`와 Maestro YAML 리플레이 내보내기 지원. | 부분 지원. `@e2` 접근성 참조와 `--settle` diff 제공. 세대별 `seq` 검증 없이 독자 Node API (`client.apps.open`, `interactions.press`) 사용. | 미지원. `scrape`, `crawl`, `map`, 영상/오디오 추출 없음. | 코딩 에이전트 QA, React Native 디버깅, CI 검증 |
| **Mobilerun (`droidrun/mobilerun`)** | 부분 지원. 커스텀 Python 에이전트 확장 (`@function` 도구 및 `mobilerun-agents`)과 원시 좌표 JSONL 매크로 리플레이 제공. 코딩 에이전트 런타임이나 실시간 codemode REPL 없음. | 미지원. 독자 Python 호출 (`phone.tap_text()`, `agent.do()`, `agent.expect()`). 매크로는 원시 좌표를 재생함. | 부분 지원. 프롬프트 기반 Pydantic `output=` 추출 지원. `scrape`, `crawl`, `map`, 영상 추출 없음. | 범용 모바일 에이전트 및 클라우드 폰 플릿 |
| **Mobile Next `mobile-mcp`** | 미지원. `/mobile-mirror` 터미널 패널을 갖춘 경량 MCP 서버. 에이전트 런타임과 결정적 SDK 없음. | 미지원. 좌표 클릭 (`mobile_click_on_screen_at_coordinates`)과 요소 참조 중심이며 결정적 스크립트 API나 세대별 `seq` 검증 없음. | 부분 지원. 저장된 화면 녹화 (`mobile_start_screen_recording` / `mobile_stop_screen_recording`), 기기 제어, 로그, 크래시 리포트 지원. `scrape`, `crawl`, `map`, 구조화 앱 데이터 추출 없음. | 실기기 및 시뮬레이터용 최소 MCP 브리지 |
| **Midscene.js** | 미지원. YAML과 JavaScript로 작성하는 비전 기반 E2E 테스트 러너. 설계상 접근성 트리와 선택자를 생략함. | 모바일 미지원. Android와 iOS에서 접근성 트리나 세대별 참조 없이 스크린샷 기반 `act`, `tap`, `query` 사용. | 부분 지원. `query()`로 현재 화면 1장 읽기 지원. `scrape`, `crawl`, `map`, 영상 추출 없음. | 비전 기반 E2E UI 테스트 |
| **Minitap `mobile-use`** | 미지원. Docker 기반 로컬 설정을 쓰는 Python LangGraph 에이전트 루프. 결정적 SDK 없음. | 미지원. 자연어 CLI 프롬프트 인터페이스. | 부분 지원. 프롬프트 기반 `--output-description` JSON 출력 지원. `scrape`, `crawl`, `map`, 영상 추출 없음. | 자연어 모바일 작업 에이전트 |

직접 소유한 앱의 QA와 E2E 테스트가 주 목적이라면 `agent-device`나 Midscene.js를, 최소한의 MCP 디바이스 브리지가 필요하다면 `mobile-mcp`를 선택하세요. 폐쇄 루프 Pi 에이전트, 세대별 참조 기반의 결정적 `phone.*` 스크립트, 앱 데이터 추출을 한 스택에서 쓰고 싶다면 Lusor를 사용하세요.

---

## Lusor Cloud 기능

Lusor Cloud ([app.lusor.ai](https://app.lusor.ai))는 호스팅 Android 및 iPhone 플릿, 페어링된 개인 폰, 전체 Lusor API를 실행합니다.

| 기능 | 제공 내용 |
| --- | --- |
| [**Vault 및 1Password `secrets`**](https://docs.lusor.ai/agents/answer-the-agent#use-saved-secrets) | Lusor Vault에 워크스페이스 자격 증명을 저장하거나 1Password 서비스 계정을 연결합니다. `secrets`에 비밀 이름(예: `["amazon.email", "amazon.password"]`)만 전달하면 Lusor가 비밀번호와 일회용 코드를 폰 입력 필드에 직접 입력해 값이 모델 컨텍스트에 들어가지 않습니다. |
| [**SMS 전화번호 및 Agent Mail**](https://docs.lusor.ai/phones/phone-numbers-and-email) | 실제 비-VoIP 미국 수신 전화번호 (`real_sim`), `voip` 번호, Agent Mail 인박스를 제공합니다. 워크스페이스 API로 수신 SMS와 이메일을 읽습니다. |
| [**Lusor Internet 및 GPS**](https://docs.lusor.ai/phones/internet-and-static-ip) | 국가, 주, 도시, 가정용/모바일 네트워크, ASN별로 폰의 출구 IP를 지정합니다. 온디맨드 또는 예약 회전 IP, 영구 고정 IP, Lusor 앱에 설정하는 사용자 보유 SOCKS5 프록시, [GPS 위치 및 타임존](https://docs.lusor.ai/phones/location-and-timezone) 제어를 지원합니다. |
| [**Live View, 녹화, `awaiting_human`**](https://docs.lusor.ai/phones/live-view) | 플랜과 기기에서 지원하는 경우 실행 화면을 보기 전용 `liveViewUrl` 링크로 엽니다. 링크된 WebRTC 스트림 API는 사용자 페어링 폰에 적용되며, 호스팅 폰에서 API 키로 원시 WebRTC 스트림 엔드포인트를 호출하면 `403`을 반환합니다. 영상 녹화와 작업 타임라인을 재생하고, `session.answer()` 또는 Lusor 앱에서 사람이 응답할 때까지 `awaiting_human` (`hitl_requested`) 상태로 실행을 일시정지합니다. |
| [**비용 상한 및 패스코드 거부**](https://docs.lusor.ai/billing/credits-and-minutes) | `agent()` 실행에 `maxCredits`를 설정해 AI, 클라우드 폰 시간, 녹화에 걸친 총 지출을 제한합니다 (`stopReason: "credit_limit_reached"`). 패스코드와 Face ID 프롬프트는 자동으로 거부되며 절대 입력되지 않습니다 (`passcode_prompt` 및 `haltOnInterruption`). |
| [**App-data API 및 에이전트**](https://docs.lusor.ai/core/overview) | 단일 호출 `agent()`, `scrape()`, `map()`, `crawl()`, `interact()` (code, direct, prompt 턴), 구조화 JSON Schema 출력, 영구 이름 지정 에이전트를 제공합니다. 영상 앱 `search()`는 활성화된 워크스페이스에서 사용할 수 있으며 권한이 없는 워크스페이스는 `unsupported_format`을 받습니다. |
| [**Lusor Phone 및 개인 기기 페어링**](https://docs.lusor.ai/help/lusor-phones) | 호스팅 Cloud Android 및 Cloud iPhone 인스턴스, TestFlight 베타 앱을 통한 개인 iPhone 페어링 (iOS 17+, iOS 27에서는 컴퓨터 불필요, iOS 17부터 26까지는 Lusor for Mac 사용), Lusor Launcher를 통한 개인 Android 페어링을 지원합니다. |

### Cloud SDK 빠른 시작

[app.lusor.ai](https://app.lusor.ai)의 **API keys**에서 API 키를 생성하고 **Phones**에서 폰을 연결한 뒤 `@lusor/sdk`를 설치합니다.

```bash
npm install @lusor/sdk
export LUSOR_API_KEY="lusor_..."
```

```ts
import Lusor from "@lusor/sdk";

const lusor = new Lusor({ apiKey: process.env.LUSOR_API_KEY! });

const task = await lusor.agent({
  prompt: "Open Settings, open About, and read the OS version and model.",
  maxCredits: 100,
  schema: {
    type: "object",
    properties: {
      version: { type: "string" },
      model: { type: "string" },
    },
    required: ["version", "model"],
  },
});

console.log(task.status, task.data, task.recordingUrl);
```

<details>
<summary>curl로 동일하게 실행하기</summary>

```bash
# 1. 워크스페이스 폰에서 작업 시작
TASK_ID=$(curl -sS https://api.lusor.ai/v1/agent \
  -H "X-Api-Key: $LUSOR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "prompt": "Open Settings, open About, and read the OS version and model.",
    "maxCredits": 100
  }' | jq -r .id)

# 2. 작업 상태와 출력 조회
curl -sS "https://api.lusor.ai/v1/agent/$TASK_ID" \
  -H "X-Api-Key: $LUSOR_API_KEY"
```

</details>

`scrape()`, `map()`, `crawl()`, `interact()`, `lusor.device(id)`, 영구 이름 지정 에이전트 (`agents.create` 및 `agents.turns.create`), `phone.sessions.create()`의 Vault `secrets`는 [`packages/sdk/README.md`](packages/sdk/README.md)를 참고하세요. 실행 가능한 npm 프로젝트는 [`examples`](examples/README.ko.md)와 [`kits`](kits)에 있습니다.

---

## 어떤 Lusor를 사용하면 될까요?

| 원하는 작업 | 사용할 구성 | 시작 위치 |
| --- | --- | --- |
| Lusor 계정 없이 본인 모델 키로 본인 Android나 iPhone에서 로컬 실행 | 이 저장소의 `npx lusor-ai` 및 Lusor Local | [본인 폰에서 빠르게 시작하기](#본인-폰에서-빠르게-시작하기-회원가입-불필요) |
| 결정적 `phone.*` 코드와 Pi 에이전트 폴백으로 반복 작업 실행 | Lusor Kits 및 `@lusor/sdk` 2.1.0 | [Lusor Kits와 App Skills](#lusor-kits와-app-skills) |
| 본인 iPhone에서 에이전트에 작업 위임 | TestFlight의 Lusor iPhone 앱 (iOS 17+, iOS 27에서는 컴퓨터 불필요, iOS 17부터 26까지는 Lusor for Mac 사용) | [TestFlight 베타 참여](https://testflight.apple.com/join/uk1zgamU) · [iPhone 앱 설치](https://docs.lusor.ai/help/install-the-iphone-app) · [iPhone 연결하기](https://docs.lusor.ai/help/connect-your-iphone) |
| 본인 Android 폰에서 에이전트에 작업 위임 | 폰에 설치하는 Lusor Launcher | [Android 폰 연결하기](https://docs.lusor.ai/help/connect-your-android) |
| Vault, SMS/Agent Mail, Lusor Internet이 포함된 호스팅 클라우드 폰 프로비저닝 | [app.lusor.ai](https://app.lusor.ai)의 Lusor Cloud | [Lusor Cloud 기능](#lusor-cloud-기능) |
| Claude, ChatGPT, Cursor, Codex, Grok, Hermes, Pi에서 폰 사용 | Lusor MCP 서버 또는 `@lusor/pi-phone-use` | [코딩 에이전트에 Lusor 추가하기](#코딩-에이전트에-lusor-추가하기) |

## 오픈소스와 Lusor Cloud

| 영역 | 이 저장소의 오픈소스 (MIT, BSD-3-Clause) | Lusor Cloud ([app.lusor.ai](https://app.lusor.ai)) |
| --- | --- | --- |
| CLI, SDK, Kits | `npx lusor-ai` CLI (MIT), `@lusor/sdk` (MIT), Python `lusor` SDK (MIT), `@lusor/pi-phone-use` (MIT), `kits/` (MIT), `skills/` (MIT), `examples/` (MIT) | 호스팅 Lusor API 및 MCP 서버 |
| 폰 연결 | Wi-Fi (`adb connect` 및 무선 디버깅), USB `adb`, Android 에뮬레이터 기반 로컬 Android. 격리 터널 WDA (`--wda-url`), USB `iproxy`, iOS 시뮬레이터 기반 로컬 iPhone. `--cloud` 클라이언트 | 호스팅 Cloud Android 및 Cloud iPhone 플릿, TestFlight iPhone 앱, Lusor for Mac, Lusor Launcher를 통한 Xcode 없는 페어링 |
| 화면 읽기 및 크롤링 | 로컬 UI 트리 읽기 (`--read tree`), BYOK `--read hybrid` 및 `--read screen`, 멀티페이지 Android 크롤 (`packages/local`), 중립 공개 화면 검사 기본값 | 튜닝된 하이브리드 화면 읽기, `map` 앱 인덱스, 영상 앱 전반의 `search` |
| 영상 및 녹화 | 로컬 `recording.mp4` 및 `steps.json` (`--record`), iPhone ReplayKit H.264 및 앱 오디오 스트림, 단일 폰 BYOK `scrape`, `crawl`, `interact --formats video` | 호스팅 WebRTC Live View, 호스팅 영상 리플레이, 대규모 실시간 멀티 폰 영상 스크래핑 |
| 비밀 관리, 메시징, 네트워킹 | 로컬 Chrome Playwright CDP (`lusor browser`), Rex 폰 패널 (`lusor rex`) | Lusor Vault 및 1Password `secrets`, 실제 비-VoIP 미국 SMS 전화번호, Agent Mail 인박스, Lusor Internet (지역, 회전, 영구 IP, BYOP SOCKS5), GPS 제어, `maxCredits`, 워크스페이스 과금 |

---

## 본인 폰에서 로컬로 실행하기 (Android 또는 iPhone)

Lusor Local은 내 컴퓨터에서 본인 폰으로 에이전트 실행, 스크랩, 크롤, `interact` 턴을 수행합니다. 본인의 API 키로 설정된 모델 공급자를 호출하며 Lusor 계정이 필요하지 않습니다.

요구 사항:

- **런타임.** Node 22.19 이상 또는 [Bun](https://bun.sh). Bun에서는 `bunx --bun lusor-ai`를 실행합니다. 전역 `lusor` 명령을 추가하려면 `npm install -g lusor-ai`를 실행합니다.
- **Android.** `PATH`에 `adb`가 있어야 하며 Wi-Fi (`adb connect` 또는 무선 디버깅), USB `adb`, 또는 Android 에뮬레이터로 연결된 Android 폰이 필요합니다.
- **iPhone.** Mac과 Xcode에서 [`apps/ios-wda`](apps/ios-wda)의 Lusor WebDriverAgent 러너를 실행해 격리 터널 (`--wda-url`, 예: 암호화된 CoreDevice 터널 또는 SSH 루프백 포워딩), USB `iproxy`, 또는 iOS 시뮬레이터로 연결합니다.
- **에이전트 실행용 모델 키.** `run`과 `interact --prompt`에 필요합니다. 기본 모델은 `deepseek/deepseek-flash` (`DEEPSEEK_API_KEY`)입니다. `ANTHROPIC_API_KEY`와 함께 `anthropic/claude-sonnet-4-6` 같은 다른 공급자를 쓰려면 `--model`을 전달합니다.

```bash
export DEEPSEEK_API_KEY="sk-..."

# 에이전트 작업을 실행하고 recording.mp4와 steps.json을 로컬에 기록
npx lusor-ai run "Open Settings and tell me which Android version this phone runs." --record

# 스크린샷과 UI 트리를 본인 비전 모델로 전송
export ANTHROPIC_API_KEY="sk-ant-..."
npx lusor-ai run "Which colour is the Settings icon?" --read hybrid --model anthropic/claude-sonnet-4-6

# 저장된 스크린샷과 함께 앱 페이지를 Markdown으로 읽기
npx lusor-ai scrape app://settings --read hybrid --formats markdown,screenshot

# Settings와 첫 두 항목이 여는 페이지 크롤링
npx lusor-ai crawl app://settings --limit 3

# 본인 비전 모델과 Whisper 호환 전사기로 TikTok 영상 5개 시청
export OPENAI_API_KEY="sk-..."
npx lusor-ai crawl app://tiktok --formats video --limit 5

# Playwright용으로 Android 폰의 Chrome DevTools Protocol 포워딩
npx lusor-ai browser
```

`devices`는 연결된 폰의 JSON 배열을 출력하며, 연결된 폰이 없으면 `[]`를 출력합니다. `adb`가 없고 응답하는 iPhone 러너도 없으면 구조화된 오류를 출력하고 종료 코드 2로 끝납니다. `run`, `scrape`, `crawl`, `interact`는 각각 하나의 JSON 객체를 출력하며 완료 시 0, 실패 시 1, 실행 전 거부 시 2를 반환합니다. 폰이 한 대만 연결되어 있으면 `--device`를 생략할 수 있습니다. 모든 플래그, 영상 스크래핑 옵션, 로컬 `interact --code` 및 `--direct` 턴, macOS용 `lusor rex` 라이브 패널은 [`packages/cli/README.md`](packages/cli/README.md)를 참고하세요.

로컬 실행은 `--record`를 전달할 때만 영상을 녹화하며 `./lusor-artifacts/sessions/<session id>/` (또는 `--artifacts <dir>`) 아래에 `recording.mp4`와 `steps.json`을 저장합니다. 녹화 파일은 내 컴퓨터에만 남고 Lusor에 업로드되지 않으며, 사용자가 전송하도록 선택한 화면 내용, 영상 프레임, 앱 오디오는 사용자가 설정한 모델, 비전, 전사 공급자로 전달됩니다.

### iPhone 및 iOS 시뮬레이터

Lusor Local은 [`apps/ios-wda`](apps/ios-wda)의 Lusor WebDriverAgent 러너를 통해 iPhone이나 iOS 시뮬레이터를 제어합니다.

1. Mac과 Xcode에서 [`apps/ios-wda/README.md`](apps/ios-wda/README.md)의 명령으로 러너를 빌드하고 `xcodebuild test-without-building`으로 실행합니다.
2. 격리 터널 (암호화된 CoreDevice 터널 또는 SSH 루프백 포워딩), libimobiledevice의 `iproxy 8100 8100`을 통한 USB 연결, 또는 iOS 시뮬레이터의 `http://127.0.0.1:8100` 직접 연결로 러너에 접속합니다. 공유 Wi-Fi LAN 바인딩은 거부됩니다.
3. `--wda-url`을 전달하거나 `LUSOR_WDA_URL`을 export합니다.

```bash
export LUSOR_WDA_URL=http://127.0.0.1:8100
npx lusor-ai devices --wda-url "$LUSOR_WDA_URL"
npx lusor-ai run "Open Settings and turn on dark mode" --wda-url "$LUSOR_WDA_URL" --record
npx lusor-ai scrape app://settings
```

플래그와 환경 변수가 모두 설정되지 않으면 로컬 명령은 `http://127.0.0.1:8100`을 탐색합니다. `iproxy`로 iPhone 녹화나 `--formats video`를 사용하려면 8100 포트와 함께 9300, 9301, 9302 포트를 포워딩하고 `PATH`에 `ffmpeg`를 두세요. ReplayKit Broadcast는 앱이 소리를 재생하는 동안 앱 오디오를 함께 전달하며, Android 영상 클립은 영상만 포함합니다.

### 저장소 클론에서 실행하기

[Bun](https://bun.sh)으로 의존성을 설치하고 `apps/agent-service`에서 `src/lusor-local.ts`를 실행합니다.

```bash
git clone https://github.com/lusor-ai/lusor.git
cd lusor
(cd packages/local && bun install) && (cd apps/agent-service && bun install)
cd apps/agent-service

bun run src/lusor-local.ts devices
bun run src/lusor-local.ts run "Open Settings and tell me which Android version this phone runs."
bun run src/lusor-local.ts crawl app://settings --limit 3
```

`runLocal` 임베딩과 [`config.toml`](apps/agent-service/config.toml)에서 커스텀 모델을 설정하는 방법은 [`apps/agent-service/README.md`](apps/agent-service/README.md)를 참고하세요.

### 네이티브 Rust CLI와 크레이트

`crates/` 아래의 Rust 워크스페이스는 세 개의 MIT 패키지를 제공합니다. [`crates/lusor-format`](crates/lusor-format)은 `wasm32-unknown-unknown`을 지원하는 화면 포매터이고, [`crates/lusor-drivers`](crates/lusor-drivers)는 로컬 Android `adb` 및 루프백 iPhone WebDriverAgent 드라이버와 세대별 스냅샷 상호작용 엔진을 담고 있으며, [`crates/lusor-cli`](crates/lusor-cli)는 독립 실행 `lusor` 바이너리(스트립된 릴리스 바이너리 3.75 MiB, 콜드 스타트업 1.17 ms)입니다. Android 제어는 Wi-Fi (`adb connect` 및 무선 디버깅), USB `adb`, Android 에뮬레이터에서 동작합니다. iPhone 제어는 격리 터널 (`--wda-url`), USB `iproxy`, iOS 시뮬레이터를 통해 루프백 (`http://127.0.0.1:8100`)의 Lusor WebDriverAgent에 연결합니다.

```bash
git clone https://github.com/lusor-ai/lusor.git
cd lusor/crates
cargo build --release -p lusor-cli
cargo install --path lusor-cli

lusor --version
lusor devices
lusor doctor
lusor interact --direct '[{"type":"state"}]'
```

모든 하위 명령어, 종료 코드, 환경 변수는 [`crates/lusor-cli/README.md`](crates/lusor-cli/README.md)를 참고하세요.

### 실험적 Blood 포트

[`experimental/lusor-blood`](experimental/lusor-blood)는 결정적 Lusor Local 코어를 [Blood](https://github.com/anomalyco/blood) (`0.0.22`)로 이식한 MIT 실험 포트입니다. Blood `0.0.22`는 실험적 프리알파 소프트웨어입니다. 프로덕션 작업에는 TypeScript `lusor-ai` CLI나 Rust `lusor-cli` 바이너리를 사용하세요. 이 포트는 결정적 로컬 코어만 다루며 Blood의 TLS와 암호화 라이브러리를 포함하지 않고 `std.Unsafe`도 사용하지 않습니다.

공식 Blood 툴체인 설치:

```bash
curl -fsSLO https://github.com/anomalyco/blood/raw/HEAD/tools/install/install.sh && sh install.sh
export PATH="$HOME/.blood/bin:$PATH"
```

`experimental/lusor-blood`에서 검사, 테스트, 빌드, 벤치마크 실행:

```bash
cd experimental/lusor-blood
blood --all-errors check
blood test
blood build --release -o ./lusor-blood
./lusor-blood devices
bash bench/run.sh
```

[`experimental/lusor-blood/BENCHMARKS.md`](experimental/lusor-blood/BENCHMARKS.md)의 3자 동등성 및 성능 결과:

| 지표 | TypeScript (Bun) | Rust (`lusor-cli` / bench) | Blood (`lusor-blood`) |
| --- | ---: | ---: | ---: |
| 바이너리 크기 (stripped) | 102.34 MiB (Bun 런타임) | 5.85 MiB CLI / 0.52 MiB bench | 1.25 MiB |
| 콜드 `--version` 시작 시간 (중앙값) | 22.16 ms | 1.41 ms CLI / 1.06 ms bench | 1.04 ms |
| 440노드 `compact` 포맷 (`large_catalog.xml`) | 2.84 ms | 1.16 ms | 1.07 ms |
| 출력 SHA-256 일치 (골든 케이스 269건 + XML 픽스처 3건) | 기준 | 완전 일치 | 완전 일치 |

전체 측정 방법과 주의 사항은 [`experimental/lusor-blood/README.md`](experimental/lusor-blood/README.md)와 [`experimental/lusor-blood/BENCHMARKS.md`](experimental/lusor-blood/BENCHMARKS.md)를 참고하세요.

---

## 저장소 구성

| 경로 | 설명 |
| --- | --- |
| [`packages/sdk`](packages/sdk) | OpenAPI 스펙에서 타입이 생성된 Lusor API TypeScript 클라이언트 (`@lusor/sdk`). MIT. |
| [`packages/sdk-python`](packages/sdk-python) | 스네이크 케이스 Lusor API Python 클라이언트 (`lusor`). MIT. |
| [`packages/cli`](packages/cli) | 로컬 폰과 `--cloud` 실행을 위한 CLI 도구 (`lusor-ai`, `npx lusor-ai`, `bunx --bun lusor-ai`, 전역 `lusor`). MIT. |
| [`packages/local`](packages/local) | 로컬 Android `adb` 드라이버, iPhone WDA 드라이버, UI 트리 리더, `InteractEngine`, 크롤 워커, 화면 검사, 로컬 녹화기 (`@lusor/local`). MIT. |
| [`apps/agent-service`](apps/agent-service) | Pi 기반 Lusor 폰 에이전트 러너, 폰 도구, 스크랩 및 크롤 러너, `lusor-local`. MIT. |
| [`packages/format`](packages/format) | 화면 요소를 모델용 압축 텍스트로 직렬화하는 패키지 (`@lusor/format`). MIT. |
| [`packages/pi`](packages/pi) | Lusor Cloud를 통해 화면 읽기, 앱 크롤링, 영상 앱 검색, 폰 에이전트 실행을 제공하는 [Pi](https://pi.dev) 확장 (`@lusor/pi-phone-use`). MIT. |
| [`apps/ios-wda`](apps/ios-wda) | Appium WebDriverAgent v16.5.0에서 포크한 Lusor WebDriverAgent 러너. BSD-3-Clause. |
| [`apps/shared-adb-lib`](apps/shared-adb-lib) | `apps/ios-wda`가 명령을 실행하기 전에 명령 필드와 텍스트를 차단 목록과 대조하는 Rust 라이브러리. MIT. |
| [`crates/lusor-format`](crates/lusor-format) | `@lusor/format`과 바이트 단위로 일치하는 Rust 화면 포매터 (네이티브 및 `wasm32` 타깃 지원). MIT. |
| [`crates/lusor-drivers`](crates/lusor-drivers) | 로컬 Android `adb` 및 루프백 iPhone WDA 드라이버와 결정적 `InteractEngine`을 제공하는 Rust 크레이트. MIT. |
| [`crates/lusor-cli`](crates/lusor-cli) | 로컬 기기 제어, 진단, 스킬 설치, 직접 상호작용을 위한 독립 실행 Rust `lusor` CLI 바이너리. MIT. |
| [`experimental/lusor-blood`](experimental/lusor-blood) | 결정적 Lusor Local 코어의 실험적 프리알파 Blood `0.0.22` 포트 및 3자 벤치마크. MIT. |
| [`kits`](kits) | `SKILL.md`, 타입이 지정된 `@lusor/sdk` 러너, JSON Schema, 검증된 샘플 출력을 포함한 실행 가능한 결과 중심 모바일 자동화 작업. MIT. |
| [`skills`](skills) | 에이전트가 특정 앱을 탐색하도록 안내하는 앱별 폴더 단위의 간결한 Markdown 가이드. MIT. |
| [`skills-unverified`](skills-unverified) | 실제 폰 검증 전 커뮤니티 및 초안 앱 스킬. MIT. |
| [`examples`](examples/README.ko.md) | 에이전트, 구조화 출력, 직접 제어에 `@lusor/sdk` 2.1.0을 사용하는 실행 가능한 TypeScript 예제. MIT. |
| [`integrations/rex`](integrations/rex) | macOS Superlogical Rex 안에서 로컬 Android, iPhone, Lusor Cloud 화면을 보고 제어하는 Rex 폰 패널 (`rexphone`). MIT. |
| [`integrations/raycast`](integrations/raycast) | 연결된 Lusor 폰에서 작업을 시작하고 작업 상태, 보기 전용 라이브 뷰, 리플레이를 확인하는 macOS용 Raycast 확장. MIT. |
| [`benchmarks/androidworld`](benchmarks/androidworld) | 2026년 11월 9일 Lusor AndroidWorld 실행 근거 자료 (벤치마크 근거로 공개된 6개 AndroidWorld 테스트 앱 스킬 포함. Lusor 에이전트는 이를 로드하지 않습니다). MIT. |

## 벤치마크 데이터

누구나 점수를 검증할 수 있도록 2026년 11월 9일 AndroidWorld 실행의 모든 작업을 공개했습니다.

- [결과](https://lusor.ai/benchmarks/androidworld)에서 두 채점기 기준 점수, 소요 시간, 비용을 확인할 수 있습니다.
- [116개 전체 작업](https://lusor.ai/benchmarks/androidworld/tasks)에 각 작업의 결과, 단계, 영상이 정리되어 있습니다.
- [lusor-ai/androidworld](https://github.com/lusor-ai/androidworld) 저장소에서 평가 방법, 작업별 결과, 단계 데이터를 한곳에 공개합니다.

116/116 점수는 2026년 11월 9일 DeepSeek V4.1 Flash (low effort)를 사용한 프로덕션 Lusor 빌드 결과입니다. 이 저장소의 오픈소스 CLI와 로컬 러너는 별도 릴리스이며 벤치마크하지 않았습니다.

## 리소스

- [문서](https://docs.lusor.ai)
- [Pi 기반 아키텍처 블로그 글](https://lusor.ai/blog/built-on-pi)
- [API 레퍼런스](https://docs.lusor.ai/api-reference/introduction)
- [SDK 변경 이력](packages/sdk/CHANGELOG.md)
- [도움말 센터](https://docs.lusor.ai/help)

## 기여하기

새로운 Kits와 App Skills를 포함해 이슈와 풀 리퀘스트를 환영합니다. 먼저 [CONTRIBUTING.md](CONTRIBUTING.md)를 읽어 주세요. 보안 취약점 제보는 [SECURITY.md](SECURITY.md)를 참고하세요.

## 책임 있는 사용

사용 권한이 있는 계정과 앱에서만 Lusor를 사용하고 각 앱의 이용약관을 준수하세요. 앱 스킬과 Kits는 내비게이션과 정상적인 앱 사용을 다루며, 앱의 보안, 요청 제한, 이용약관을 우회하는 제출물은 받지 않습니다.

## 라이선스

저장소 루트, `packages/cli`, `packages/local`, `apps/agent-service`, `packages/sdk`, `packages/sdk-python`, `packages/pi`, `packages/format`, `apps/shared-adb-lib`, `crates/*`, `experimental/lusor-blood`, `integrations/*`, `plugins`, `examples`, `challenges`, `skills`, `kits`, `skills-unverified`, `benchmarks`, `docs`는 MIT License로 배포됩니다 ([LICENSE](LICENSE) 참고). `apps/ios-wda`는 WebDriverAgent의 포크로 [`apps/ios-wda/LICENSE`](apps/ios-wda/LICENSE)의 BSD 3-Clause License가 적용됩니다. 서드파티 코드를 포함한 저장소 내 모든 라이선스는 [NOTICE](NOTICE)에 정리되어 있습니다.

---

[Website](https://lusor.ai) · [Docs](https://docs.lusor.ai) · [Discord](https://discord.gg/9tET4gQPV4) · [X](https://x.com/lusor_ai) · [Privacy](https://lusor.ai/privacy) · [Terms](https://lusor.ai/terms)
