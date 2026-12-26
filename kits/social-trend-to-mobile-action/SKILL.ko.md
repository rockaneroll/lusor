---
name: social-trend-to-mobile-action
description: "호스팅된 /v1/search 영상 검색으로 트렌딩 크리에이터를 발굴한 뒤, 실제 iPhone 또는 Android 폰에서 상위 크리에이터의 네이티브 프로필을 열어 쓰기 작업 없이 채널 정보를 조회합니다."
capabilities: [read, act]
keywords: [read-to-mobile, search, video, social, youtube, tiktok, instagram, creator, trend, 검색, 영상, 소셜, 유튜브, 틱톡, 인스타그램, 크리에이터, 트렌드]
platform: [android, ios]
---

# 소셜 트렌드 탐색에서 모바일 조회까지

시뮬레이터는 개발 중인 앱을 테스트합니다. Lusor는 사람들이 실제로 사용하는 앱을 실행합니다.

iOS 시뮬레이터는 개발용 빌드나 호환되는 사전 빌드 앱을 실행할 수 있지만 App Store 설치나 실제 로그인된 사용자 상태를 제공하지 않습니다. 이 Kit은 Android와 iPhone에서 호스팅 영상 검색과 실제 폰의 네이티브 조회를 하나의 워크플로로 연결합니다. `POST /v1/search`로 트렌딩 크리에이터를 찾고 반응이 가장 높은 핸들을 선택한 뒤, 같은 폰의 네이티브 앱에서 해당 크리에이터의 채널이나 프로필을 직접 엽니다.

## 권한과 멈추는 조건

- **권한:** `read`, `act`
- **멈추는 조건:** 읽기 전용 프로필 조회입니다. 채널 정보를 읽은 직후 즉시 멈춥니다. 명시적 요청 없이 `Subscribe`, `Follow`, `Like`, `Comment`, `Share`, 또는 `DM`을 절대 탭하지 않습니다.

## 2단계 워크플로 동작 방식

### 1단계: `POST /v1/search`를 통한 호스팅 읽기

1. `APP`이 `youtube`이고 `PREP_SHORTS`가 활성화되어 있으면, 러너는 `lusor.interact()`로 `app://youtube`를 열고 `Dismiss`가 표시되면 탭한 뒤 `Shorts`를 탭하며, 검색 시작 전에 `lusor.stopInteraction()`을 호출합니다. `noop` 또는 `cancelled` 중지 응답이면 검색으로 진행하고, 중지 실패는 그대로 전파되어 `/v1/search` 전에 중단됩니다. 콜드 홈 화면에서 시작할 때 `Shorts` 탭을 먼저 열면 YouTube Shorts 검색 품질이 좋아집니다.
2. 러너는 활성화된 워크스페이스에서 `format: "video"`와 `app`(`youtube`, `tiktok`, 또는 `instagram`)을 지정해 `POST /v1/search`를 전송합니다.
3. 러너는 작업이 완료될 때까지 `GET /v1/search/{id}`를 폴링합니다. `result_unavailable`이 포함된 HTTP `503` 응답은 재시도하지 않고 종료 오류로 처리합니다.
4. 반환된 영상은 반응 수치 순으로 정렬합니다(좋아요 우선, 그다음 댓글 순이며 `1.2M`, `20K` 같은 축약 수치를 파싱함). 이를 통해 최상위 크리에이터 핸들을 선택합니다.

앱 세션 참고 사항:

- YouTube Shorts는 콜드 홈 화면에서 시작할 때 `Shorts` 탭을 먼저 열면 가장 잘 동작합니다.
- TikTok과 Instagram은 게스트 탐색이 제한된 기기에서 로그인된 세션이 필요합니다.

### 2단계: `@lusor/sdk`를 통한 실제 폰 모바일 동작

1. 러너는 같은 실제 Android 또는 iPhone 기기에서 `app://<app>`을 대상으로 `lusor.agent()`를 호출합니다.
2. 에이전트는 선택된 크리에이터의 네이티브 채널 또는 프로필 페이지로 이동해 `channelName`, `handle`, `subscribers`, `videoCount`, `bio`, `topTitles`를 추출합니다. 추출한 `handle`에서 앞뒤 공백과 선행 `@`를 제거하고 소문자로 정규화한 값이 `selectedCreator.handle`과 일치하지 않으면 러너는 결과를 거부합니다.
3. 2단계 프롬프트는 에이전트에게 읽기 전용을 유지하도록 지시하며, 러너는 쓰기 동작을 시작하지 않습니다. JSON 출력의 `writeActionExecuted: false`는 서버가 검증한 UI 탭 기록이 아니라 읽기 전용 프롬프트 제약과 러너가 쓰기 작업을 시작하지 않았음을 기록합니다.

## 입력값

| 환경 변수 | 필수 여부 | 기본값 | 용도 |
| - | - | - | - |
| `LUSOR_API_KEY` | 예 (Cloud) | | 워크스페이스 사이드바에서 발급한 Lusor API 키 |
| `LUSOR_DEVICE_ID` | 아니요 | 첫 번째 연결된 폰 | 대상 폰 ID |
| `APP` | 아니요 | `youtube` | 대상 앱: `youtube`, `tiktok`, 또는 `instagram` |
| `QUERY` | 아니요 | `espresso` | 주제 검색어 (1~200자 Unicode 문자열, 제어 문자 및 짝 없는 서로게이트 불가) |
| `VIDEO_LIMIT` | 아니요 | `2` | 호스팅 검색 중 시청할 영상 수 (1~50 정수) |
| `PREP_SHORTS` | 아니요 | `true` | `APP=youtube`일 때 검색 전 `lusor.interact()`로 YouTube `Shorts` 탭 열기 |
| `MAX_CREDITS` | 아니요 | `120` | 2단계 `lusor.agent()`에 전달하는 크레딧 상한 |
| `LUSOR_BASE_URL` | 아니요 | `https://api.lusor.ai` | Lusor API 오리진 (자격 증명 없는 `http` 또는 `https` 오리진) |

## Lusor Cloud에서 실행하기

```bash
npm install
LUSOR_API_KEY="lusor_..." APP=youtube QUERY="espresso" VIDEO_LIMIT=2 npm start
```

API 호출 없이 러너 타입 검사:

```bash
npm run typecheck
```

## Lusor Cloud 계정 없이 로컬에서 실행하기

`npx lusor-ai`와 본인 모델 키로 본인 폰에서도 같은 2단계 패턴을 실행할 수 있습니다. 로컬 폰 제어는 Android에서 Wi-Fi (`adb connect` 및 무선 디버깅), USB `adb`, Android 에뮬레이터로 동작하며, iPhone에서는 Mac과 Xcode로 WebDriverAgent를 실행해 격리 터널, USB `iproxy`, 또는 iOS 시뮬레이터로 연결합니다.

```bash
# Stage 1: Crawl YouTube Shorts locally with your own vision and transcription keys
npx lusor-ai crawl app://youtube/shorts --formats video --limit 2

# Stage 2: Open the top creator's native channel on the same phone and read profile details
npx lusor-ai interact app://youtube --prompt "Search for @tannercolsoncoffee, open the channel page, and read channel name, handle, subscriber count, video count, bio, and top visible video titles. Do not subscribe, like, or comment."
```

## 출력

러너는 [`output.schema.json`](output.schema.json)에 맞는 JSON을 검증해 출력합니다. YouTube에서 실제 폰으로 처음부터 끝까지 검증한 실행 결과는 [`sample-output.json`](sample-output.json)에서 확인할 수 있습니다(`espresso` 검색어, 영상 2개 분석, 좋아요 `1.2M` 및 댓글 `8908`개로 `@tannercolsoncoffee` 선택, 채널 프로필 `Tanner Colson` 확인: 구독자 `1.23M`, `328 videos`, 소개글, 상위 영상 제목, `writeActionExecuted: false`).

## 출시 예정 Read to Mobile Act Kits

해당 호스팅 읽기 엔드포인트가 출시되면 아래의 결과 중심 Read to Mobile Act Kits가 추가로 제공될 예정입니다.

- **App Store Review to Real-Phone Bug Repro:** 최근 부정적인 App Store 또는 Google Play 리뷰를 수집한 뒤, 보고된 크래시나 흐름을 실제 iPhone 또는 Android 폰에서 재현합니다.
- **In-App Price Check:** 공개 상품 목록을 조회한 뒤, 실제 폰에서 로그인된 모바일 앱의 실시간 가격, 배송비, 회원 할인을 확인합니다.

## 명시적 요청 없이 쓰기나 반응 남기지 않기

- 사용자가 명시적으로 요청하지 않는 한 `Subscribe`, `Follow`, `Like`, `Comment`, `Share`, 또는 `Message`/`DM`을 절대 탭하지 마세요.
- 호스팅 `/v1/search`를 시작하기 전에 폰이 비어 있도록 항상 `lusor.stopInteraction()`으로 `Shorts` 준비 세션을 중지하세요.
- 모든 읽기 전용 프로필 조회 실행에서는 `writeActionExecuted`를 `false`로 유지하세요. 이 필드는 서버가 검증한 쓰기 기록이 아니라 읽기 전용 프롬프트 제약과 러너가 쓰기 작업을 시작하지 않았음을 문서화합니다.
