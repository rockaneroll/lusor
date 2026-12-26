---
name: mobile-qa-checkout
description: "고정 순서의 phone.snapshot()과 스냅샷 참조 탭, StaleRefError 복구로 Swag Labs에서 전체 결제 QA 검사를 실행하고, 예상치 못한 화면이 나오면 AI 에이전트가 대신 이어받아 처리합니다."
capabilities: [read, act]
keywords: [qa, checkout, e2e, swag-labs, snapshot-refs, stale-ref, mobile-testing, 결제, 스냅샷 참조, 모바일 테스트]
platform: [android, ios]
---

# 모바일 QA 결제 검사

로그인부터 `Checkout Overview`까지 정해진 절차대로 모바일 결제 스모크 테스트를 실행합니다. 이 Kit은 속도와 재현성을 위해 `lusor.interact()`와 `phone.*` 스크립트(`phone.snapshot()`, `phone.tap({ ref, seq })`, `StaleRefError` 복구)를 사용하며, 예상치 못한 화면이 흐름을 막으면 같은 세션에서 AI 에이전트가 이어받아 처리합니다.

## 권한과 멈추는 조건

- **권한:** `read`, `act`
- **멈추는 조건:** `Checkout Overview` 화면에서 `FINISH`가 표시되는 것을 확인한 뒤 멈춥니다. `ALLOW_FINISH=true`로 명시적으로 요청하지 않는 한 `FINISH`를 절대 탭하지 않습니다.

## 입력값

| 환경 변수 | 필수 여부 | 기본값 | 용도 |
| --- | --- | --- | --- |
| `LUSOR_API_KEY` | 예 | | 워크스페이스 사이드바에서 발급한 Lusor API 키 |
| `LUSOR_DEVICE_ID` | 아니요 | 첫 번째 연결된 폰 | 대상 폰 ID |
| `SWAG_APP_URL` | 아니요 | `app://com.swaglabsmobileapp` | 실행할 앱 주소 |
| `SWAG_USERNAME` | 아니요 | `standard_user` | Swag Labs 데모 계정 사용자명 |
| `SWAG_PASSWORD` | 아니요 | `secret_sauce` | Swag Labs 데모 계정 비밀번호 |
| `ALLOW_FINISH` | 아니요 | `false` | 테스트가 `Finish`를 탭하도록 명시적으로 원할 때만 `true`로 설정 |

## 실행 방법

```bash
npm install
LUSOR_API_KEY="lusor_..." npm start
```

API 호출 없이 러너 타입 검사:

```bash
npm run typecheck
```

## 출력

러너는 [`output.schema.json`](output.schema.json)에 맞는 JSON을 검증해 출력합니다. 실제 폰으로 검증한 실행 결과는 [`sample-output.json`](sample-output.json)에서 확인할 수 있습니다(`Sauce Labs Backpack` `$29.99`, `Sauce Labs Bike Light` `$9.99`, 상품 소계 `$39.98`, 세금 `$3.20`, 총액 `$43.18`, `finishVisible: true` 및 `finishTapped: false` 상태로 정지).

## 명시적 요청 없이 주문하거나 Finish를 탭하지 않기

- 기본적으로 이 Kit은 `Checkout Overview`에서 멈추어 품목 목록, 소계, 세금, 총액을 검증하고 `FINISH`가 보이는지 확인한 뒤 `finishTapped: false` 상태로 유지합니다.
- 사용자가 주문 완료를 명시적으로 요청하거나 `ALLOW_FINISH=true`를 설정한 경우에만 `FINISH`를 탭하세요.
