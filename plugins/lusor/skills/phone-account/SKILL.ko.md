---
name: phone-account
description: Lusor 계정 권한, 플랜 한도, 크레딧 또는 폰 사용 시간 한도, 추가 크레딧 팩, 보너스 크레딧, Ambassadors, Affiliates, OAuth와 API 키 간 도구 가용성 차이, 키리스 한도, 또는 클라우드 폰 시작이나 계정 문제 신고 전 결제 경계를 확인할 때 사용합니다.
---

# 폰 계정, 권한 및 한도

이 스킬은 워크스페이스 권한(entitlements)을 확인하고, 결제 및 플랫폼 경계를 지키며, 계정이나 플랜 변경을 안전하게 안내할 때 사용합니다. 다른 Lusor 스킬 없이 단독으로 사용할 수 있습니다.

## 제공되는 도구 목록을 먼저 확인하기

- `lusor_capabilities` 또는 `lusor_account_entitlements`는 현재 세션의 도구 목록에 포함되어 있고 스키마를 확인한 경우에만 호출하세요. 존재하지 않는 인자를 만들어 내지 마세요.
- **도구가 없거나 거부된 경우의 핸드오프:** `lusor_account_entitlements`가 없거나 거부되면 잔액이나 한도를 추측하지 마세요. 세션 도구에서 이미 반환된 검증된 상태만 공유하고(원시 오류나 민감 필드 제외), 사용자가 [app.lusor.ai](https://app.lusor.ai)의 Billing 및 Plans 메뉴에서 확인하도록 안내하세요. Lusor MCP 도구가 전혀 연결되어 있지 않다면 클라이언트에서 Lusor MCP 서버를 연결해 로그인하거나 [app.lusor.ai](https://app.lusor.ai)를 열도록 안내하세요.

## 연결 방식별 도구 단계 (참고용)

사용할 수 없는 도구를 약속하지 말고 세션 범위를 정확히 구분해 설명하세요.

- **OAuth 기본 구성 (도구 19개):** 앱 데이터, 에이전트 작업, 폰 설정 및 진단, 직접 제어, 문제 신고를 지원합니다. 클라우드 폰 관리 도구와 Code Mode 도구는 OAuth에서 거부됩니다.
- **API 키 기본 구성 (도구 26개):** 기본 19개 도구에 클라우드 폰 관리 도구 5개(`lusor_add_phone`, `lusor_remove_phone`, `lusor_wipe_phone`, `lusor_install_app`, `lusor_list_app_installs`)와 Code Mode 도구 2개(`lusor_api_ref`, `lusor_api_call`)가 추가됩니다.
- **키리스(Keyless) OAuth (서버에서 활성화된 경우):** 로그인 없이 본인 Android 폰용 도구 7개(`lusor_connect_phone`, `lusor_list_phones`, `lusor_get_phone`, `lusor_check_connection`, `lusor_screenshot`, `lusor_screen_state`, `lusor_phone_action`)만 실행되며 폰당 하루 최대 50회의 상태 변경 동작이 가능합니다. 키리스 iPhone 페어링과 나머지 OAuth 도구 12개는 로그인 및 소유권 연결(claim) 링크를 반환합니다.

## iPhone 및 클라우드 폰 시작 경계

1. **기존 iPhone 이용 범위만 허용합니다.** 페어링된 개인 iPhone과 기존 Cloud iPhone은 기존 약관 범위에서만 동작합니다. 시간제 iPhone 시작, 시간제 iPhone 요금 안내, 구매 폴백을 제안하거나 시도하지 마세요.
2. **권한이 있는 시간제 Cloud Android만 시작합니다 (`lusor_start_phone`이 제공되는 경우).**
   - 먼저 권한과 한도를 확인하고(`lusor_account_entitlements`가 제공되는 경우), `lusor_start_phone`의 제공된 스키마에서 프리뷰 및 확인 필드를 점검하세요.
   - 정확한 프리뷰 내용, 기기 유형, 한도 또는 사용량 영향을 사용자에게 보여 주고 명시적 확인을 받은 뒤에만 시작하세요.
3. **채팅이나 API를 통한 결제 행위 금지.** 어떤 도구나 API 호출로도 결제, 폰 구매, 구독, 플랜 변경, 무단 업그레이드, 초과 과금, 자동 충전을 시작하지 마세요.
4. **권한이 막히면 대체 경로 없이 중단합니다.** 권한이 없거나 소진되었거나 거부되었거나 지원되지 않는 경우(`lusor_start_phone`이 없거나 필수 프리뷰 필드가 없는 경우 포함) 즉시 중단하고 [app.lusor.ai](https://app.lusor.ai)로 안내하세요. 구매 도구로 폴백하거나, 다른 폰으로 임의 전환하거나, 차단된 권한을 우회하기 위해 폰에서 에이전트나 사용자 동작으로 대체하지 마세요.

## 추가 크레딧, Ambassadors 및 Affiliates

아래 다섯 가지 라이브 옵션을 서로 구분해서 안내하고, 승인이나 크레딧 지급, 수익 지급을 절대 보장하지 마세요.

- **유료 일회성 크레딧 팩:** 워크스페이스 관리자는 [app.lusor.ai](https://app.lusor.ai)의 Billing에서 만료되지 않는 크레딧 2,500, 10,000, 50,000, 100,000, 500,000개 팩을 구매할 수 있습니다([docs.lusor.ai/help/plans-and-credits](https://docs.lusor.ai/help/plans-and-credits)). 단가는 Free 플랜 기준 1,000크레딧당 $2.00(2,500크레딧 입문 팩 $5.00)부터 Scale 및 Business 플랜 기준 1,000크레딧당 $1.25까지이며, 월간 기본 포함 크레딧을 모두 사용한 뒤에 차감됩니다. 에이전트는 결제나 구매를 직접 시작하지 않습니다.
- **선택형 온보딩 보너스 크레딧:** [app.lusor.ai](https://app.lusor.ai)의 Getting Started에 있는 라이브 5단계 Social Credit Pack은 완전 선택 참여(opt-in) 작업 5개를 통해 총 최대 650크레딧을 제공하며, 여기에는 즉시 지급 최대 325크레딧이 포함됩니다(650 + 325가 아닙니다). 항목은 GitHub star(검증 완료 250, 즉시 125), X follow(검증 완료 100, 즉시 50), LinkedIn follow(검증 완료 100, 즉시 50), 페이지 팔로우와 별개인 Lusor 고정 게시물 LinkedIn like(검증 완료 100, 즉시 50), YouTube subscribe(검증 완료 100, 즉시 50)입니다. 이미 수령한 항목만큼 잔여 한도가 줄어듭니다. 잔액이 0일 때는 전화번호 인증에 양수 잔액이 필요하므로 가능한 즉시 지급 항목을 먼저 수령해야 합니다. 모든 작업은 완전 선택 참여이며 설정 중 자동으로 실행되지 않습니다. 라이브 보너스만 안내하고 미출시 보너스나 크레딧을 약속하지 마세요.
- **App Skill 기여 바운티 (온보딩과 별개):** [CONTRIBUTING.md](https://github.com/lusor-ai/skills/blob/main/CONTRIBUTING.md#credit-bounty)에 따라 기준을 충족하는 신규 App Skill에는 2,500크레딧, 실질적인 플로우 또는 참고 문서 업데이트에는 500크레딧이 지급됩니다. 실제 폰 검증과 메인테이너 리뷰를 거쳐 검증된 메인 카탈로그(`skills/`)로 승격된 경우에만 지급되며, `skills-unverified/` 병합만으로는 크레딧이 지급되지 않습니다.
- **Ambassadors (승인제 월간 크리에이터 크레딧):** Founding 50 Lusor Builders([lusor.ai/ambassadors](https://lusor.ai/ambassadors), [docs.lusor.ai/ambassadors-and-affiliates](https://docs.lusor.ai/ambassadors-and-affiliates))는 30일마다 공개 데모, 튜토리얼, 저장소 또는 앱 스킬 1건을 게시합니다. 등급은 Ambassador(월 25,000크레딧), Lead(월 50,000크레딧, 3개월 연속 활동 후 자격 부여), Fellow(월 100,000크레딧, 초대 전용)이며 도달률에 따른 고정 급여나 현금 보너스는 없습니다. 신청은 support@lusor.ai로 접수합니다.
- **Affiliates (현금 추천 커미션):** [lusor.ai/affiliates](https://lusor.ai/affiliates) 참여자는 Dub Partners를 통해 추천한 유료 고객 결제액의 15%를 12개월간 반복 현금 커미션으로 받습니다. 유료 고객 결제에만 적용되며 자기 추천이나 브랜드 상표 검색 광고는 금지됩니다. Ambassadors도 함께 참여할 수 있습니다.

## 계정 지원 및 출력 안전 규칙

- 결제 설정, 업그레이드, 결제 수단, 인보이스, 워크스페이스 멤버십 변경은 [app.lusor.ai](https://app.lusor.ai)로 안내하세요.
- 사용자가 계정, 플랜, 결제 문제 신고를 요청하고 `lusor_report_issue`가 제공되는 경우 먼저 `confirm_draft` 없이 `kind: "account"`로 호출해 정확한 초안 문구를 보여 주고, 사용자가 승인한 뒤에만 `confirm_draft`를 포함해 전송하세요. `lusor_report_issue`가 없거나 거부되면 [app.lusor.ai](https://app.lusor.ai)로 안내하세요.
- 환불, 크레딧 지급, 예외 요금을 약속하지 마세요. 채팅이나 신고 초안에 마스킹되지 않은 민감 필드, 토큰, 스크린샷, 서명된 비공개 미디어 URL, 원시 오류 덤프를 포함하지 마세요.
