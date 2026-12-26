---
name: instagram
description: Android와 iPhone용 Instagram 앱을 탐색하고 자동화합니다. 프로필 탐색, 게시물 좋아요, 계정 팔로우, 사용자 검색, 스토리 및 릴스 조회 작업에 사용합니다.
keywords: [instagram, insta, follow, like, post, story, reel, reels, profile, feed, explore, comment, dm, message, search instagram, 인스타그램, 인스타, 팔로우, 좋아요, 릴스, 스토리, 프로필]
platform: [android, ios]
app_package: com.instagram.android
bundle_id: com.burbn.instagram
---

# Instagram 앱 탐색 및 자동화

## 앱 실행
- 패키지: `com.instagram.android`
- 실행 호출: `open_app({ app: "com.instagram.android", activity: ".activity.MainTabActivity" })` (LAUNCHER 인텐트를 쓰려면 `activity`를 생략합니다.)
- 콜드 스타트에는 3~5초가 걸리므로 조작 전에 기다립니다.
- 기본적으로 Home 피드로 열립니다.

## 하단 내비게이션 탭
화면 하단에 왼쪽부터 다섯 개 탭이 있습니다.
- Home: 게시물, 스토리, 릴스 피드
- Search & Explore: 사용자, 태그, 장소 검색 및 탐색 그리드
- Create (+), 중앙: 새 게시물, 릴스, 스토리 작성
- Reels: 숏폼 동영상 피드
- Profile: 내 프로필 페이지

최신 버전에서는 탭 순서가 바뀌거나 바에 Messages가 들어갈 수 있습니다. 위치가 아니라 라벨(Home, Search, Reels, Profile)로 탭을 선택합니다.

## 검색 흐름
1. **Search & Explore** 탭(돋보기 아이콘)을 탭합니다.
2. 상단의 검색창을 탭합니다.
3. `type({ text: "<query>" })`로 사용자명이나 해시태그를 입력합니다. 이전 검색어를 지우려면 `clear: true`를 전달합니다.
4. `key({ keyCode: 66 })`으로 Enter를 눌러 제출합니다.
5. 결과는 Top, Accounts, Audio, Tags, Places 탭으로 나뉩니다.
6. 결과에서 원하는 계정이나 태그를 탭합니다.

## 프로필 페이지
- **팔로워/팔로잉 수**는 탭 가능하며, 누르면 팔로워 또는 팔로잉 목록이 열립니다.
- 소개(bio) 아래에 **게시물 그리드**가 표시됩니다. 썸네일을 탭해 게시물을 엽니다.
- 다른 사용자 프로필의 소개 아래에는 **Follow/Unfollow 버튼**이 나타납니다.
- 프로필 헤더에는 사용자명, 프로필 사진, 게시물 수, 팔로워 수, 팔로잉 수, 소개가 표시됩니다.

### 프로필 그리드 콘텐츠 필터링
- 그리드는 최신순으로 정렬됩니다(왼쪽 상단이 가장 최근 게시물).
- 접근성 라벨로 콘텐츠 유형을 구분합니다: `"Reel by..."`, `"Photo by..."`, `"N photos by..."`(캐러셀).
- 작업이 사진만 대상으로 한다면 탭하기 전에 라벨로 걸러내고, 그렇지 않으면 모든 유형을 사용할 수 있습니다.
- 좋아요 버튼은 모든 콘텐츠 유형에서 동일하게 동작합니다.

## 팔로워/팔로잉 목록
- 프로필에서 팔로워 또는 팔로잉 수를 탭해 엽니다.
- Follow/Following 버튼이 붙은 스크롤 가능한 사용자 목록이 표시됩니다.
- 각 항목에는 프로필 사진, 사용자명(username), 표시 이름(display name), Follow/Following 버튼이 들어 있습니다.
- "처음 5명의 팔로워를 알려줘" 같은 데이터 수집 작업에서는 스크롤하면서 확인한 각 사용자의 `username`과 `display_name`을 `progress.list`에 기록하고, 수집한 항목이 작업 조건과 맞는지 검증한 뒤 정규화된 행으로 `done()`에 반환합니다.
- 목록 스크롤: `swipe({ startX: 540, startY: 1800, endX: 540, endY: 600, durationMs: 300 })`.

## 로그인 흐름 (`type_secret` 자격 증명 사용)
로그인이 필요한 작업에서는 자격 증명 볼트를 사용합니다. `phone_type`로 자격 증명 값을 직접 입력하거나 사용자에게 붙여 넣어 달라고 요구하지 않습니다(에이전트 가이드라인의 Credentials 참고). 사용 가능한 시크릿 ID는 시스템 프롬프트의 CREDENTIALS 섹션에 나열되어 있습니다(예: `instagram.username`, `instagram.password`). CREDENTIALS 섹션이 없으면 볼트가 없는 세션이므로 로그인을 시도하지 말고 `request_human()`을 호출합니다.

1. `phone_open({ app: "com.instagram.android" })`로 앱을 엽니다. "Join Instagram" 환영 화면이 나오면 "I already have a profile"을 탭해 로그인 양식(사용자명/이메일/휴대폰 번호 및 비밀번호 입력 칸과 "Log in" 버튼)을 엽니다. 바로 Home 피드가 열리면 이미 로그인된 상태입니다.
2. `phone_snapshot`으로 화면을 읽으면 각 로그인 입력 칸에 스냅샷 `ref`(예: `e4`)가 붙습니다.
3. `phone_tap({ selector: { ref: "<username-field-ref>" } })`로 사용자명 칸에 포커스한 뒤 시크릿 ID로 입력합니다.
   `type_secret({ secret_id: "instagram.username", clear: true })`
4. `phone_tap({ selector: { ref: "<password-field-ref>" } })`로 비밀번호 칸에 포커스한 뒤 시크릿 ID로 입력합니다.
   `type_secret({ secret_id: "instagram.password", clear: true })`
5. **Log in** 버튼을 탭합니다.
6. 로그인 직후 뜨는 안내 화면("Save your login info?", "Turn on notifications")은 아래 자주 겪는 문제 항목대로 "Not now" 또는 `phone_back({})`으로 닫습니다.

참고:
- 에이전트는 자격 증명 값을 볼 수 없으며, `type_secret`은 컨텍스트 밖에서 값을 해석해 포커스된 칸에 입력한 뒤 `{ ok, secret_id }`만 반환합니다. 진행 기록과 `done()` 결과 등 모든 곳에서 자격 증명은 ID로만 표기합니다.
- 알 수 없는 `secret_id`를 전달하면 사용 가능한 ID 목록이 담긴 오류가 반환됩니다. 추측한 값으로 `phone_type`을 호출하지 말고 목록에 있는 ID로 다시 시도합니다.
- 2단계 인증(2FA) 프롬프트는 볼트 흐름 범위 밖이므로 나타나면 `request_human()`을 호출합니다.

## 피드 및 게시물
- 게시물에는 사용자명, 이미지/동영상, 좋아요 버튼(하트), 댓글 버튼, 공유 버튼, 저장 버튼이 표시됩니다.
- **좋아요 버튼**: 게시물 이미지 아래의 하트 아이콘을 탭해 좋아요/취소합니다.
- 게시물 이미지를 **더블 탭**해도 좋아요가 눌리지만, ADB에서는 더블 탭 타이밍이 불안정하므로 신뢰성을 위해 하트 버튼을 사용합니다.
- 액션 버튼 아래에 좋아요 수와 캡션이 표시됩니다.
- 댓글 링크는 "View all N comments"로 표시되며 탭하면 댓글이 열립니다.

### 게시물의 좋아요 누른 사용자 목록 열기
**중요**: "Liked by [username] and others" 텍스트는 전체 목록을 여는 요소가 아닙니다.

- 해당 텍스트를 탭하면 그 한 명의 프로필로 이동해 막다른 길이 됩니다.
- 전체 좋아요 목록 바텀 시트를 열려면 "Liked by" 텍스트 왼쪽의 작은 프로필 원형 아이콘 묶음인 **"User avatars"** ViewGroup을 탭해야 합니다.
- 대상 요소 패턴: `TextView "Liked by..."` 바로 앞에 위치한 `<ViewGroup /> "User avatars"`.
- 열리는 바텀 시트(`layout_container_bottom_sheet`, 제목 "Likes") 안에 `row_user_imageview` 항목으로 구성된 스크롤 목록이 들어 있습니다.

## 릴스 (Reels)
- 하단 바의 Reels 탭을 엽니다. 각 릴스는 전체 화면으로 즉시 재생됩니다.
- 위로 스와이프하면 다음 릴스로, 아래로 스와이프하면 이전 릴스로 이동합니다. 더블 탭은 좋아요를 누르므로 요청받지 않았다면 절대 더블 탭하지 않습니다.
- 왼쪽 하단: 프로필 아바타와 사용자명, 옆의 Follow 버튼, 그 아래 캡션("more"로 펼침), 맨 아래 오디오 출처 순으로 배치됩니다. 오디오 출처와 Follow 버튼은 캡션의 일부가 아닙니다.
- 오른쪽 레일(위에서 아래로): 좋아요 수가 붙은 하트, 댓글 수가 붙은 말풍선, 공유용 종이비행기, 점 세 개 메뉴 순입니다. 종이비행기나 메뉴는 댓글 수가 아닙니다.
- 댓글 시트에 "Add the first comment"가 보이면 댓글이 없다는 뜻입니다.
- 재생 중인 릴스의 접근성 라벨은 비어 있거나 이전 상태일 수 있습니다. 현재 릴스의 스크린샷에서 사용자명, 캡션, 수치를 읽습니다.
- Sponsored 또는 "Paid partnership"이 표시된 릴스는 광고나 유료 게시물이므로 작업 대상이 아니면 스와이프해 넘깁니다.

## 스토리 (Stories)
- Home 피드 상단에 원형 스토리 아이콘이 표시됩니다.
- 스토리 원을 탭하면 스토리 뷰어가 열립니다.
- 스토리 뷰어에서 오른쪽 절반을 탭하면 다음으로, 왼쪽 절반을 탭하면 이전으로 이동하고, 오른쪽으로 스와이프하면 다음 사용자의 스토리로 넘어갑니다.
- 스토리는 몇 초 뒤 자동으로 넘어갑니다.

## 접근성 참고사항
- Android Instagram에는 **라벨이 없는 버튼**이 일부 있습니다. 특히 Activity 피드(알림)의 좋아요/취소 버튼은 라벨이 없는 경우가 많습니다.
- 피드의 게시물과 릴스는 접근성 트리가 묶어 놓아 터치만으로 구분하기 어려울 수 있습니다.
- 하트(좋아요) 아이콘은 상태에 따라 보통 `"Like"` 또는 `"Unlike"` 콘텐츠 설명을 가집니다.
- Follow/Unfollow 버튼에는 명확한 텍스트 라벨이 있습니다.

## iPhone
- `phone_open({app: "com.burbn.instagram"})`로 엽니다. 탭, 검색, 프로필, 릴스 모두 위 설명대로 동작합니다.
- 별도 뒤로가기 키가 없으므로 `phone_back({})`으로 화면 왼쪽 상단의 뒤로 화살표를 탭합니다.
- 이 스킬의 라벨은 실제 화면에 표시되는 라벨입니다. `row_feed_button_like` 같은 Android 리소스 ID는 iPhone에 없으므로 화면 라벨(Like, Comment, Share, Follow)로 컨트롤을 찾습니다.

## 자주 겪는 문제
- **팝업**: 알림 권한 요청, "Turn on Notifications" 모달, "Add to Home Screen" 프롬프트가 뜰 수 있습니다. `back`이나 "Not Now", "Skip"으로 닫습니다.
- **로그인 장벽**: 일부 작업은 로그인이 필요합니다. 로그인 화면이 나타나면 작업이 막히므로 `request_human()`을 호출합니다.
- **속도 제한(Rate limiting)**: 좋아요, 팔로우, 댓글을 너무 빠르게 반복하면 Instagram의 자동화 탐지가 작동할 수 있습니다. 자연스러운 간격을 두고 실행합니다.
- **릴스 자동 재생**: Reels 탭으로 이동하면 동영상이 자동 재생되며 접근성 트리가 빠르게 변합니다. 릴스 작업이 아니라면 다른 탭으로 이동합니다.
- **키보드가 요소를 가림**: 검색어를 입력한 뒤 키보드가 결과를 가릴 수 있습니다. 필요하면 `key({key:"back"})`으로 키보드를 닫거나 스크롤합니다.
- **비공개 프로필**: `row_profile_header_empty_profile_notice_title` = "This account is private"로 판별합니다. 팔로우 없이 게시물에 접근할 수 없어 참여 작업이 실패하므로 건너뛰고 다음 대상으로 넘어가며, 재시도를 피하기 위해 건너뛴 사용자를 기록해 둡니다.

## 참여 작업 (게시물 좋아요)
- 검색으로 대상 사용자 프로필로 이동합니다.
- 게시물 그리드를 스크롤해 게시물 썸네일을 탭해 엽니다.
- 하트 아이콘(Like 버튼)을 탭해 좋아요를 누릅니다.
- `key({key:"back"})`으로 프로필 그리드로 돌아갑니다.
- 방문한 사용자와 사용자별 좋아요 수를 메모리에 기록합니다.

### 좋아요 반영 확인 신호
- 좋아요 버튼은 `<Button id="row_feed_button_like" />`입니다.
- 탭이 성공하면 콘텐츠 설명이 `"Like"`에서 `"Unlike"`로 바뀝니다.
- 탭한 뒤 UI 상태를 다시 조회해 상태 변경이 반영됐는지 확인합니다.

### 탐색 깊이: 좋아요 목록, 좋아요 누르기, 복귀
게시물의 좋아요 누른 사용자 목록에서 들어가 게시물에 좋아요를 누른 뒤 좋아요 목록 바텀 시트로 돌아오려면 **뒤로가기를 2번** 눌러야 합니다.
1. 게시물 화면에서 해당 사용자 프로필로 뒤로가기
2. 사용자 프로필에서 원래 게시물의 좋아요 목록 바텀 시트로 뒤로가기

## 대기 시간 기준
- 앱 콜드 스타트: 3~5초
- 검색 결과, 프로필 페이지, 스토리 로드: 1~2초
- 게시물 열기: 1초
- 페이지 스크롤 안정화: 500ms
