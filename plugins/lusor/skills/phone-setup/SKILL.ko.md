---
name: phone-setup
description: 사용자가 아직 Lusor에 연결된 폰이 없거나, 본인 iPhone 또는 Android 폰을 페어링하려고 하거나, 오프라인, 일시 정지, 사용 중, 연결 불가 상태의 폰 문제를 겪거나, Lusor MCP 시작 방법을 물을 때 사용합니다.
---

# 폰 설정 및 연결 점검

이 스킬은 새 워크스페이스 온보딩, 개인 iPhone 또는 Android 폰 페어링, 이미 페어링된 폰의 연결 진단에 사용합니다. 다른 Lusor 스킬 없이 단독으로 사용할 수 있습니다.

## 세션 도구 확인 및 읽기 전용 진단 우선 실행

1. `lusor_check_connection`, `lusor_list_phones`, `lusor_connect_phone`이 제공되는지 확인하세요. `lusor_capabilities`는 제공되는 경우에만 호출합니다. 존재하지 않는 도구 이름이나 파라미터를 만들어 내지 마세요.
2. **도구 부재 또는 거부 핸드오프:** Lusor MCP 도구가 없거나 거부되면 클라이언트 설정에서 Lusor MCP 서버를 연결해 로그인하거나, [app.lusor.ai](https://app.lusor.ai)와 [docs.lusor.ai/help](https://docs.lusor.ai/help)를 열어 폰을 연결하거나 확인하도록 안내하세요.
3. 폰이 오프라인, 일시 정지, 사용 중, 연결 불가로 보이거나 새로 페어링하기 전에는 항상 `lusor_check_connection`(기기 `id`를 쓰는 선택적 `phone_id`, 또는 `"android"`나 `"iphone"` 값을 쓰는 `platform`)을 호출하세요. 이 도구는 워크스페이스 기기 상태만 읽으며 링크를 발급하거나 스크린샷을 찍거나 작업을 시작하지 않습니다.
4. **이미 연결된 폰을 다시 페어링하지 않습니다.** `lusor_check_connection`이나 `lusor_list_phones`에서 폰이 이미 페어링된 상태(`offline`, `paused`, `busy`, `setting_up`, `route_unavailable`)로 나타나면 `lusor_connect_phone`을 다시 안내하지 마세요. `verified_checks`와 수동 확인 항목 `manual_checks`(`check_on_phone`)를 구분해 보고하고, 반환된 `troubleshoot_url` 또는 `guide`를 전달하세요.

## 플랫폼별 최초 페어링

해당 플랫폼에 페어링된 폰이 없거나 사용자가 다른 폰을 추가로 페어링하겠다고 요청한 경우에만 `lusor_connect_phone({ platform: "android" })` 또는 `lusor_connect_phone({ platform: "iphone" })`을 호출하세요. 플랫폼을 아직 모르면 먼저 물어보세요.

- **본인 Android 폰 (Android 12 이상):** 먼저 `wait_seconds` 없이 `lusor_connect_phone({ platform: "android" })`를 호출하세요. 반환된 원탭 `link`(30분간 유효)와 `steps`(필요 시 Lusor Launcher 설치, `Sign in` 탭, 이 폰에서 `Confirm` 탭)를 안내합니다. 폰 화면에 `XXXX-XXXX` 코드가 표시되면 채팅이 아니라 [app.lusor.ai](https://app.lusor.ai)에 입력하도록 안내하세요. 페어링 링크 토큰을 요약이나 문제 신고에 기록하거나 반복하지 마세요.
- **본인 iPhone on iOS 27 (Mac 없이 Wi-Fi 무선 연결):** 절차를 안내하기 전에 iOS 27에서 Wi-Fi로 무선 연결할지 아니면 Mac을 통해 연결할지 먼저 물어보세요. 무선 iOS 27 연결이라면 Mac 설치기 절차를 밀어붙이지 말고 [docs.lusor.ai/help/install-the-iphone-app](https://docs.lusor.ai/help/install-the-iphone-app)으로 안내한 뒤 `lusor_connect_phone({ platform: "iphone", wait_seconds: 50 })` 또는 `lusor_check_connection({ platform: "iphone" })`으로 준비 상태를 확인하세요.
- **본인 iPhone on iOS 17~26 (Mac 경유):** `lusor_connect_phone({ platform: "iphone" })`가 반환한 Lusor Mac 앱용 `link`와 `steps`를 안내하세요. 로컬 및 페어링 폰 제어는 Wi-Fi, 격리 터널, 에뮬레이터, 시뮬레이터, USB 경로를 모두 지원합니다.
- **페어링 완료 대기:** 사용자가 폰에서 페어링을 시작하면 `status`가 `"connected"`가 되고 `phone`이 나타날 때까지 `wait_seconds: 50`으로 `lusor_connect_phone`을 호출해 대기하세요(폴링 시 새 링크를 발급하지 않습니다).

## 클라우드 폰 및 iPhone 경계

- **기존 iPhone 이용 범위만 허용합니다.** 페어링된 개인 iPhone과 기존 Cloud iPhone은 기존 약관 범위에서만 동작합니다. 시간제 iPhone 시작, 시간제 iPhone 요금 안내, 구매 폴백을 제안하거나 시도하지 마세요.
- **권한이 있는 Cloud Android 시작 (`lusor_start_phone`이 제공되는 경우에만):** 먼저 권한과 한도를 확인하고(`lusor_account_entitlements`가 제공되는 경우), `lusor_start_phone` 스키마를 점검한 뒤 정확한 프리뷰와 한도를 보여 주고 사용자의 명시적 확인을 기다리세요.
- **클라우드 시작이 막혔거나 도구가 없는 경우:** `lusor_start_phone`이 없거나 거부되었거나 권한이 없다면 Lusor 계정에서 개인 폰 페어링이 무료임을 설명하고 [app.lusor.ai](https://app.lusor.ai)의 Phones 메뉴로 안내하세요. API 키 도구로 구매를 안내하거나 막힌 권한을 앱 내 동작으로 대체하지 마세요.

## 키리스(Keyless) OAuth 세션

서버에서 키리스 OAuth가 활성화된 경우 로그인 없이 본인 Android 폰용 도구 7개만 실행됩니다(폰당 하루 최대 50회 상태 변경 동작). 키리스 iPhone `lusor_connect_phone`과 나머지 OAuth 도구 12개는 로그인 및 소유권 연결(claim) 링크를 반환합니다. 사용자가 로그인하고 폰을 연결한 뒤 다시 접속할 수 있도록 해당 링크를 전달하되, 요약이나 보고서에 원시 claim 토큰을 기록하거나 되풀이하지 마세요.

## 준비 완료 확인

준비가 끝나면 폰의 `name`, `platform`, `id`(`phone_id`를 받는 도구에만 `phone_id`로 전달)를 알려 주세요. 사용자가 요청할 때만 간단한 화면 확인(`lusor_screenshot` 또는 `lusor_screen_state`)이나 첫 작업을 제안하세요. 설정 후 사용자가 추가 크레딧, 크리에이터 크레딧, 추천 프로그램에 대해 물으면 설정 흐름을 끊거나 구매를 시작하거나 크레딧을 약속하지 말고 [app.lusor.ai](https://app.lusor.ai)의 Billing 및 Getting Started, [lusor.ai/ambassadors](https://lusor.ai/ambassadors), [lusor.ai/affiliates](https://lusor.ai/affiliates)(또는 설치된 경우 `phone-account`)를 안내하세요. 사용 중인 폰에서 스크린샷을 폴링하지 말고, 베어러 라이브 뷰 티켓 URL, 내부 위젯 메타데이터, 토큰, 서명된 비공개 미디어 URL, 원시 오류를 노출하지 말며, 채팅에서 비밀번호, 암호, 인증 코드를 요구하지 마세요.
