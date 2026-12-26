---
name: lusor-phone
description: Lusor Cloud 또는 이 컴퓨터에 연결된 iPhone과 Android 폰(iOS 시뮬레이터와 Android 에뮬레이터 포함)을 lusor_* 도구로 제어하고 읽습니다. 사용자가 폰 작업 실행, 앱 화면 읽기, 앱 크롤링 또는 매핑, TikTok, Instagram, YouTube 영상 검색, 폰 스크린샷 촬영, iPhone이나 Android 작업 실행, Lusor 크레딧 확인, 폰 연결, 카탈로그 앱 설치, 또는 Lusor Phone 추가, 삭제, 초기화를 요청할 때 사용합니다.
---

# Lusor 폰

`lusor_*` 도구는 사용자의 API 키로 Lusor API를 호출해 Lusor 워크스페이스의 실제 iPhone 및 Android 폰에서 동작합니다. `mode: "local"`을 지정하면 이 컴퓨터에 연결된 폰도 제어할 수 있습니다. 아래의 *이 컴퓨터에 연결된 폰* 섹션을 참고하세요.

## 설정

Lusor Cloud를 사용하려면 Lusor 계정과 API 키가 필요합니다. `LUSOR_API_KEY`가 없거나 거부되어 호출이 실패하면 사용자에게 다음 단계를 안내하세요.

1. <https://app.lusor.ai/?utm_source=pi&utm_medium=package&utm_campaign=pi-phone-use> 에서 Lusor 계정을 만듭니다.
2. 워크스페이스를 열고 사이드바에서 **API keys**를 선택해 API 키를 생성합니다.
3. Pi를 시작하는 셸에서 `export LUSOR_API_KEY="your_api_key"`를 실행한 뒤 Pi를 재시작합니다.
4. <https://app.lusor.ai/?utm_source=pi&utm_medium=package&utm_campaign=pi-phone-use> 에서 본인 iPhone 또는 Android 폰을 페어링하거나 Lusor Phone을 추가합니다.

사용자에게 API 키를 채팅에 붙여 넣으라고 요구하지 마세요.

## 작업 전 확인 사항

1. `lusor_devices`를 호출해 폰 목록을 조회하세요. 각 항목에는 id, platform, 연결 플래그, `state`(`ready`, `connected`, `unauthorized`, `offline`)가 포함됩니다.
2. 로컬 Android 폰이 `unauthorized`로 보고되면 폰 잠금을 해제하고 화면의 디버깅 허용 창을 수락한 뒤 `lusor_devices`를 다시 실행하도록 안내하세요. `offline`으로 보고되면 USB를 다시 연결하거나 무선 디버깅 / `adb connect`를 다시 연결(또는 에뮬레이터 재시작)한 뒤 `lusor_devices`를 다시 실행하도록 안내하세요. `unauthorized`나 `offline` 상태의 기기에서는 폰 동작을 실행하지 마세요.
3. `lusor_devices`가 로컬 폰과 함께 `cloudError`를 반환하면 Lusor Cloud 조회는 실패했지만 로컬 폰은 `mode: "local"`로 계속 사용할 수 있습니다. 사용자가 클라우드 폰을 요청했다면 클라우드 오류 내용을 함께 알리세요.
4. 워크스페이스에 폰이 두 대 이상 있으면 모든 작업 호출에 해당 폰의 id를 `device`로 전달하세요.
5. 폰은 한 번에 하나의 작업만 실행합니다. 새 작업을 시작하기 전에 `action: "occupancy"`와 `device_id`로 `lusor_devices`를 호출해 현재 실행 중인 작업을 확인하세요.

## 도구 선택

| 사용자 요청 | 사용할 도구 |
| --- | --- |
| 앱에 어떤 화면 주소가 있는지 목록 조회 | `lusor_map`. 폰을 건드리지 않고 즉시 응답합니다. |
| 화면 1개의 텍스트, 필드 또는 스크린샷 읽기 | `app://` 주소와 함께 `lusor_scrape`. JSON 필드가 필요하면 `schema`를 전달합니다. |
| 한 화면 아래의 여러 페이지 읽기 | 시작 주소, `limit`, `max_depth`와 함께 `lusor_crawl`. |
| TikTok, Instagram, YouTube에서 검색한 영상 조회 | `query`와 `app`을 지정한 `lusor_search`. |
| 한 화면에서 정확한 단계 실행(참조 읽기, 탭, 입력, 스와이프, 타이핑, 스크린샷) | `direct`를 지정한 `lusor_interact`. |
| 화면을 대상으로 짧은 스크립트 실행 | `code`를 지정한 `lusor_interact`. `await phone.tap({ text: "Search" })` 또는 `const snap = await phone.snapshot(); await phone.tap({ ref: "e0", seq: snap.seq });`처럼 `phone`을 쓰는 JavaScript 스크립트를 전달합니다. |
| 한 화면에서의 몇 가지 단계를 자연어로 지시 | `prompt`를 지정한 `lusor_interact`. |
| 여러 앱에 걸친 다단계 작업이나 판단이 필요한 작업 | 완결된 `prompt`를 지정한 `lusor_agent`. |
| 현재 플랜과 남은 크레딧 확인 | `action: "balance"`를 지정한 `lusor_account`. |
| 본인 iPhone 또는 Android 연결 | `action: "connect_phone"`과 `platform`을 지정한 `lusor_account`. 반환된 링크와 단계를 안내합니다. |
| Lusor Phone에 앱 설치 | `lusor_account`에서 `action: "catalog"`로 앱을 찾고, `app_id`와 `device_id`로 `"install_app"`을 실행한 뒤 `"installs"`로 진행 상황을 추적합니다. |
| Lusor Phone 추가, 삭제 또는 초기화 | `action: "add_phone"`, `"remove_phone"`, `"wipe_phone"`을 지정한 `lusor_account`. 아래의 *먼저 확인하기* 섹션을 참고하세요. |

데이터만 필요하다면 읽기 도구(`map`, `scrape`, `crawl`, `search`)를 우선 사용하세요. 단계가 정해져 있으면 `interact`, 정해져 있지 않으면 `agent`를 사용합니다.

`lusor_interact`는 여러 턴에 걸쳐 하나의 작업을 유지합니다. `id`와 다음 `prompt`, `code` 또는 `direct`를 전달해 이어 가고, 작업이 끝나면 `id`와 `stop: true`로 종료해 폰을 해제하세요.

## 턴별 Interact 사용법

Lusor Cloud와 로컬 모드 모두 `lusor_interact`에서 동일한 스냅샷 참조 및 셀렉터 인터페이스를 제공합니다.

- **`direct` `state`와 세대별 참조.** `{type:"state"}`는 단조 증가하는 `seq`와 각 요소가 세대별 `ref`(`e0`, `e1`, ...)를 갖는 `elements` 배열을 반환합니다. 현재 스냅샷의 요소에 바로 동작하려면 `{type:"tap",ref:"e0",seq:1}` 또는 `{type:"fill",ref:"e1",seq:1,text:"Wi-Fi",clear:true}`를 전달하세요.
- **`direct` 셀렉터와 좌표.** `tap`은 선언적 셀렉터 `{type:"tap",text:"General"}`(또는 선택적 0 기반 `index`를 포함한 `desc`, `res`)와 원시 좌표 `{type:"tap",x,y}`도 지원합니다. `fill`은 `{type:"fill",selector:{text|desc|res,index?},text,clear?}`도 지원합니다.
- **`code` 스크립트.** `code` 내부에서 `const snap = await phone.snapshot()`을 호출해 `{ seq, elements }`를 읽은 뒤, `phone.tap(target)`, `phone.longTap(target)`, `phone.type(target, text)`, `phone.wait(target)`, `phone.text(target)`, `phone.visible(target)`, `phone.count(target)`에 타깃 객체를 직접 전달하세요. 현재 화면 컨트롤에는 `{ ref, seq? }`를, 이후 화면에는 `{ text, index? }`, `{ desc, index? }`, `{ res, index? }`, `{ describe }`를 사용하고(`{ x, y }` 좌표 타깃은 `phone.tap`과 `phone.longTap`에서만 지원), `phone.press(key)`, `phone.back()`, `phone.home()`, `phone.scroll(direction)`, `phone.swipe(...)`, `phone.open(appOrUrl)`, `phone.screenshot()`도 사용할 수 있습니다.
- **`stale_ref` 복구.** 턴 사이에 화면이 바뀌었거나 참조가 이전 `seq`를 가리키면 `ref` 기반의 `direct` `tap`이나 `fill`은 아무 탭이나 입력도 수행하지 않고 `stale_ref`로 실패하며, `output`에 실패한 동작 JSON(`code: "stale_ref"`, `expectedSeq`, `currentSeq`, 최신 참조가 담긴 `screen`)을 반환합니다. `state`를 다시 호출하지 말고 `output`에서 새 `ref`와 `seq`를 골라 다음 턴에서 다시 시도하세요.

## 이 컴퓨터에 연결된 폰

사용자가 이 컴퓨터에 연결된 폰(Wi-Fi `adb connect`, 무선 디버깅, USB `adb`, Android 에뮬레이터로 연결된 Android 기기, 또는 격리 터널, USB `iproxy`, iOS 시뮬레이터의 WebDriverAgent 러너로 연결된 iPhone)을 가리킬 때 `mode: "local"`을 사용하세요.

- `mode: "local"`로 `lusor_devices`를 호출하면 연결된 로컬 기기 목록이 나옵니다. 목록에 표시되지 않는 iPhone이나 iOS 시뮬레이터는 `http://127.0.0.1:8100` 같은 러너 주소를 `wda_url`로 전달하세요.
- 모든 호출에 로컬 폰의 id를 `device`로, 또는 해당 러너 주소를 `wda_url`로 전달하세요.
- `lusor_interact`, `lusor_scrape`, `lusor_crawl`, `lusor_agent`는 해당 호출 안에서 끝까지 실행되며 크레딧을 쓰지 않습니다. 로컬 인터랙트 세션은 `local-` 접두사가 붙은 id로 이어 가고 `stop: true`로 종료하세요.
- `direct`와 `code` 턴은 모델 키가 필요 없습니다. `prompt` 턴과 `lusor_agent`는 `DEEPSEEK_API_KEY` 같은 사용자 본인의 모델 키를 사용합니다.
- 로컬 스크랩은 Markdown과 스크린샷을 반환하며 `schema`를 받지 않습니다. 로컬 크롤링은 Android에서 동작합니다. `lusor_map`, `lusor_search`, `lusor_account`는 Lusor Cloud 전용입니다.
- 호출에서 기본 `lusor` CLI를 `PATH`에서 찾지 못했다고 나오면 `npm install -g lusor-ai`로 설치하거나 `lusor`를 `PATH`에 추가하도록 안내하세요. `LUSOR_CLI_BIN` 경로를 찾지 못했다고 나오면 재설치 대신 `LUSOR_CLI_BIN`을 확인하거나 해제하도록 안내하세요. 권한 거부 오류가 나오면 설치기를 실행하거나 권한을 자동으로 바꾸지 말고 사용자가 직접 실행 권한을 부여하도록(예: `chmod +x`) 안내하세요.

## 앱 주소 형식

주소는 `app://<app>/<path>` 형식이며 앱 이름 뒤에 각 화면 이름을 소문자와 하이픈으로 이어 붙입니다(예: `app://settings/general/about`). 스크랩이나 크롤링 전에 `url: "app://<app>"`으로 `lusor_map`을 호출해 알려진 주소 목록을 확인하고, 필요하면 `search`로 범위를 좁히세요. Android에서는 `lusor_scrape`와 `lusor_interact`에 `https` 웹 페이지 주소도 전달할 수 있습니다.

## 작업 대기

`lusor_scrape`, `lusor_crawl`, `lusor_search`, `lusor_agent`, `lusor_interact`는 작업을 시작하고 최대 `wait_seconds`(기본 60초, 최대 600초) 동안 기다립니다.

- 대기 시간이 먼저 끝나면 결과에 작업 `id`가 반환되며 작업은 계속 실행됩니다.
- 계속 기다리려면 같은 도구에 해당 `id`를 다시 전달해 호출하세요.
- 같은 작업을 절대 다시 시작하지 마세요. 중복 실행되어 크레딧이 두 번 차감됩니다.

긴 크롤링 결과는 여러 부분으로 나뉘어 반환됩니다. 다음 페이지를 읽으려면 해당 `id`와 `offset`으로 `lusor_crawl`을 호출하세요.

## 계정 및 폰 관리

카탈로그 앱 설치는 Lusor Phone에서만 동작합니다. 사용자 본인 폰에서는 `lusor_agent`에 App Store나 Play Store에서 앱을 설치하도록 요청하세요.

`add_phone`, `remove_phone`, `wipe_phone`은 비용이 발생하거나 폰 데이터를 삭제하므로 반드시 2단계로 호출합니다.

1. 먼저 `confirm` 없이 호출합니다. 결과는 프리뷰일 뿐 아무것도 변경되지 않으며 가격, 크레딧, 플랜에 포함된 폰, 유료 Lusor Inbox 주소 변동 사항, 또는 초기화로 삭제되는 항목을 보여 줍니다.
2. 프리뷰 내용을 사용자에게 이해하기 쉽게 보여 주고 확인을 요청합니다.
3. 사용자가 동의한 뒤에만 `confirm: true`와 프리뷰의 `preview_id`를 전달해 다시 호출합니다(`remove_phone`과 `wipe_phone`에는 동일한 `device_id` 포함). 프리뷰는 10분 후 만료되며 한 번만 적용됩니다.

첫 번째 호출에 `confirm: true`를 절대 전달하지 마세요. 확인된 호출 결과가 불확실하다고 반환되면 새 견적을 요청하지 말고 먼저 `lusor_devices`로 상태를 확인하세요.

## 에이전트의 질문 처리

`lusor_agent`가 질문을 반환하면(상태 `awaiting_human`) 사용자에게 질문 내용을 전달하고, `action: "reply"`, 작업 `id`, `reply`로 답변을 보내세요. 비밀번호나 일회용 인증 코드를 묻는 질문은 에이전트를 통하지 않고 사용자가 직접 Lusor 앱에서 입력합니다. 작업을 중지하려면 `action: "stop"`을 사용하세요.

## 먼저 확인하기

`Buy`, `Pay`, `Subscribe`, `Delete`, `Remove`, `Send`, `Post`, `Sign out`을 탭하거나 계정 또는 결제 설정을 변경하는 모든 단계 전에 채팅에서 사용자의 명시적 승인을 받으세요. 이 규칙은 `direct`, `code`, `prompt`, `agent` 모두와 `lusor_account`의 `confirm: true`에 동일하게 적용됩니다. 이런 작업을 `lusor_agent`에 맡길 때는 해당 단계 직전에 멈추라고 프롬프트에 명시하세요.

## Rex 라이브 폰 팬

macOS의 Superlogical Rex에서 `/lusor-rex on`을 실행하거나 `LUSOR_REX_AUTO=1`을 설정하면 로컬 Android, 로컬 iPhone, Lusor Cloud 실행 시 옆면 폰 팬을 자동으로 열거나 재사용합니다.
Rex 안에서 원격 Lusor MCP나 `liveViewUrl`을 반환하는 도구를 사용할 때는 `rexphone open --url <liveViewUrl> --focus=false`를 실행해 터미널 옆에서 폰 화면을 확인하세요.

## 비용

작업은 사용자 워크스페이스의 크레딧을 사용하며 각 결과에 사용된 크레딧이 표시됩니다. `lusor_agent`에 `max_credits`를 전달해 작업 상한을 지정할 수 있습니다. 사용자가 더 많은 페이지를 요청하지 않는 한 크롤링은 `limit`과 `max_depth`를 작게 유지하세요.
