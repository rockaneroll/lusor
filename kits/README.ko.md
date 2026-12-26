# Lusor Kits

[English](README.md) | **한국어 (Korean)**

시뮬레이터는 개발 중인 앱을 테스트합니다. Lusor는 사람들이 실제로 사용하는 앱을 실행합니다. iOS 시뮬레이터는 개발용 빌드나 호환되는 사전 빌드 앱을 실행할 수 있지만 App Store 설치나 실제 로그인된 사용자 상태를 제공하지 않습니다. Lusor Kits는 실제 Android와 iPhone 앱에서 동작하는 실행 가능한 결과 중심 모바일 자동화 작업입니다. 각 Kit은 설치 가능한 영문 `SKILL.md`와 한국어 문서 `SKILL.ko.md`, 타입이 정의된 `@lusor/sdk` 러너(`run.ts`), JSON Schema (`output.schema.json`), 검증된 실제 폰 출력(`sample-output.json`)을 함께 제공합니다.

## Kits와 스킬

이 저장소는 모바일 자동화 지식을 두 개의 레이어로 나눕니다.

- [`../skills/`](../skills/): 한 앱 안에서 조작 요소가 어디에 있는지, 어떤 단계가 동작하는지, 어떤 함정을 피해야 하는지를 에이전트에 알려주는 간결한 앱별 내비게이션 매뉴얼입니다.
- `kits/`: 정해진 순서대로 실행되는 `phone.*` 스크립트, 화면이 예상과 달라졌을 때 대신 이어받는 AI 에이전트, 선언된 권한과 멈추는 조건, JSON Schema, 실제 폰에서 검증된 출력을 하나로 묶은 결과 중심 모바일 자동화 작업입니다.

## 제공되는 Kits

아래 링크는 각 Kit의 한국어 가이드(`SKILL.ko.md`)로 바로 연결됩니다. 영문 원문은 각 Kit 폴더의 `SKILL.md`에 있습니다.

| Kit | 권한 | 멈추는 조건 | 반환 결과 |
| --- | --- | --- | --- |
| [`mobile-qa-checkout`](mobile-qa-checkout/SKILL.ko.md) | `read`, `act` | 명시적 요청 없이는 `Finish`를 탭하기 전 `Checkout Overview`에서 멈춤 | 품목 목록, 상품 소계, 세금, 주문 총액, `finishVisible`, `finishTapped` |
| [`amazon-price-compare`](amazon-price-compare/SKILL.ko.md) | `read` | 읽기 전용. 명시적 요청 없이는 장바구니 담기나 주문을 하지 않음 | Buy Box 가격, 정가, 평점, 리뷰 수, 순위가 매겨진 신품/중고 오퍼 |
| [`airbnb-stay-finder`](airbnb-stay-finder/SKILL.ko.md) | `read` | 읽기 전용. 명시적 요청 없이는 예약하거나 호스트에게 메시지를 보내지 않음 | 1박 상한가 이하의 순위별 숙소 목록, 표시 총액 및 1박 가격 |
| [`tiktok-video-research`](tiktok-video-research/SKILL.ko.md) | `read` | 읽기 전용. 명시적 요청 없이는 좋아요, 댓글, 팔로우를 하지 않음 | 크리에이터 표시 이름, 캡션, 반응 수치, 광고 여부, 구조화된 핵심 요약 |
| [`social-trend-to-mobile-action`](social-trend-to-mobile-action/SKILL.ko.md) | `read`, `act` | 읽기 전용 프로필 조회. 명시적 요청 없이는 구독, 팔로우, 좋아요, 댓글, DM을 하지 않음 | 순위가 매겨진 `/v1/search` 영상 탐색, 최상위 크리에이터 선택, 네이티브 채널/프로필 정보 (`writeActionExecuted: false`) |
| [`authenticated-purchase`](authenticated-purchase/SKILL.ko.md) | `read`, `act`, `transact` | 주문 전 사용자 승인 (`awaiting_human`)에서 멈춤. Vault 비밀 값은 모델에 전달되지 않음 | 영수증 요약, 상품 가격, 세금, 총액, 승인 상태, 녹화 참조 |

## 스킬 설치하기

이 저장소에서 코딩 에이전트로 기본 영문 Kit 스킬(`SKILL.md`)을 설치합니다.

```bash
npx skills add lusor-ai/lusor
```

`npx skills add lusor-ai/lusor`는 기본 영문 `SKILL.md` 스킬을 설치하며 한국어 파일을 자동으로 선택하지 않습니다. 한국어 지침을 사용하려면 위 표의 각 Kit `SKILL.ko.md` 링크를 직접 열어 사용하고, 에이전트가 같은 지침을 중복 로드하지 않도록 한 번에 하나의 언어만 로드하세요.

## Lusor Cloud에서 Kit 실행하기

모든 Kit은 Node 18.17+와 `@lusor/sdk` 2.1.0을 대상으로 하는 독립 TypeScript 프로젝트입니다.

1. [Lusor 앱](https://app.lusor.ai)의 **API keys**에서 API 키를 생성하세요.
2. **Phones**에서 폰을 연결하세요: Lusor Cloud Android, Lusor Cloud iPhone, 또는 본인 소유의 페어링된 Android나 iPhone을 사용할 수 있습니다.
3. 원하는 Kit을 실행하세요:

```bash
cd mobile-qa-checkout
npm install
LUSOR_API_KEY="lusor_..." npm start
```

워크스페이스에 폰이 두 대 이상 연결되어 있으면 `LUSOR_DEVICE_ID`를 설정하세요.

## 로컬 폰에서 사용하기

Lusor Cloud 계정 없이 로컬 CLI (`npx lusor-ai`)로 본인 폰에서 모바일 작업을 실행할 수도 있습니다. 로컬 폰 제어는 Android에서 Wi-Fi (`adb connect` 및 무선 디버깅), USB `adb`, Android 에뮬레이터로 동작하며, iPhone에서는 격리 터널 WebDriverAgent (`--wda-url`), USB `iproxy`, iOS 시뮬레이터로 동작합니다.

예를 들어 본인 모델 키로 TikTok 영상 리서치를 로컬에서 실행할 수 있습니다.

```bash
npx lusor-ai crawl app://tiktok --formats video --limit 5 --prompt "Summarize each startup marketing video and return 4 takeaways."
```

각 Kit 폴더의 `SKILL.ko.md`와 `SKILL.md`에서 입력 변수, 권한, 멈추는 조건, 출력 스키마를 확인할 수 있습니다.
