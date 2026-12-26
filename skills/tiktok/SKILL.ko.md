---
name: tiktok
description: Android와 iPhone용 TikTok 앱을 탐색하고 콘텐츠를 읽습니다. For You 또는 Following 피드, 동영상 시청 및 내용 읽기, 좋아요·댓글·저장·공유 수, 크리에이터 프로필, 사운드, TikTok 검색 작업에 사용합니다.
keywords: [tiktok, tik tok, for you, fyp, following, video, feed, like, comment, share, bookmark, creator, sound, search tiktok, 틱톡, 동영상, 피드, 크리에이터, 댓글, 검색]
platform: [android, ios]
app_package: com.zhiliaoapp.musically
bundle_id: com.zhiliaoapp.musically
---

# TikTok

## 앱 실행 및 이동
- `phone_open({app: "com.zhiliaoapp.musically"})`로 앱을 엽니다. Android와 iPhone의 앱 ID가 동일합니다.
- 앱은 For You 피드로 열립니다. 상단에 Following과 For You 탭이 있고 지역에 따라 LIVE 또는 Explore가 추가됩니다. 오른쪽 상단에 Search 아이콘(돋보기)이 있습니다.
- 하단 바에는 Home, Friends 또는 Shop, Create 버튼(+), Inbox, Profile이 있습니다. 위치가 아니라 라벨로 탭을 선택합니다.
- 각 동영상은 화면 전체를 채웁니다. 위로 스와이프하면 다음 동영상으로, 아래로 스와이프하면 이전 동영상으로 이동합니다.
- 동영상을 한 번 탭하면 일시정지됩니다. 더블 탭은 좋아요를 누르므로 요청받지 않았다면 절대 더블 탭하지 않습니다.

## 동영상 읽기
피드는 전체 화면 동영상이며 재생 중에는 텍스트 라벨이 없거나 최신 상태가 아닐 수 있습니다. `watch_video`를 사용할 수 있으면 한 번 호출해 현재 재생 중인 동영상을 보고 읽습니다. 첫 번째 반복 시 자동으로 멈추며 크리에이터, 캡션, 음성 전사, 시각 장면, 화면 텍스트, 수치를 반환합니다. `watch_video`를 쓸 수 없거나 정적 시각 확인이 필요할 때 `phone_screenshot`을 사용합니다.
- 왼쪽 하단(위에서 아래로): TikTok 피드에서 캡션 바로 위의 흰색 줄은 `@handle`이 아니라 크리에이터의 표시 이름(display name)입니다. 실제 `@handle`은 크리에이터 프로필을 열어야 나타나므로 피드의 표시 이름을 `@handle`로 적지 않습니다. 그 아래에 해시태그가 포함된 캡션, 이어서 음표 아이콘이 붙은 사운드 줄이 나옵니다. "Contains:"로 시작하는 줄이나 재생 삼각형, "original sound"는 캡션이 아닙니다. 잘린 캡션을 펼치려면 "more"를 탭합니다.
- 긴 캡션을 텍스트로 직접 탭하지 않습니다. 텍스트 선택자가 일치하지 않으면 이를 찾으려 스크롤하면서 여러 동영상을 넘겨 버립니다. 대신 `watch_video`나 정적 `phone_screenshot`으로 캡션을 읽습니다.
- 오른쪽 레일(위에서 아래로): 크리에이터 프로필 사진(아래의 +는 팔로우 버튼), 좋아요 수가 붙은 하트, 댓글 수가 붙은 말풍선, 저장 수가 붙은 북마크, 공유 수가 붙은 화살표, 맨 아래 회전하는 사운드 디스크 순입니다.
- 말풍선 아래 "Add 1st"는 댓글이 없다는 뜻이고, 화살표 아래 "Share"는 공유 수가 표시되지 않는다는 뜻입니다.
- 말풍선을 탭하면 댓글 시트가 열립니다. X를 누르거나 아래로 스와이프해 닫습니다.
- 사운드 디스크를 탭하면 해당 사운드 페이지와 그 사운드를 쓴 동영상 목록이 열립니다.

## 검색 및 프로필
- 오른쪽 상단의 Search 아이콘(돋보기)을 탭해 검색 화면을 엽니다. 상단 입력창에는 자주 인기 추천어 플레이스홀더가 표시되며 오른쪽의 "Search"가 제출 버튼입니다. `phone_snapshot`에서 얻은 스냅샷 `{ref}`로 "Search" 왼쪽의 검색 입력창 자체를 지정해 검색어를 입력하고 Enter를 누릅니다. "Search"를 먼저 누르면 플레이스홀더 검색어가 제출됩니다. 결과에는 Top, Videos, Users, Sounds, LIVE, Hashtags 등의 탭이 있습니다. 검색 결과나 프로필 그리드의 동영상 타일도 `phone_snapshot`의 스냅샷 `{ref}`로 엽니다.
- 로그인 시트를 X로 닫으면 로그아웃 상태에서도 검색과 Videos 탭을 사용할 수 있습니다.
- 프로필에는 @handle, Following·Followers·Likes 수, Follow 버튼, 동영상 그리드가 표시됩니다. 고정 동영상에는 "Pinned" 라벨이 붙어 맨 앞에 나오므로 첫 타일이 항상 최신 동영상은 아닙니다.

## iPhone 최초 실행
화면이 다음 순서로 나타납니다.
1. 시스템 알림 권한 요청: Don't Allow를 탭합니다.
2. Allow 버튼이 있는 TikTok 자체 권한 안내 화면: 아무것도 허용하지 않고 닫습니다.
3. 하단에 "Agree and continue"가 있는 약관 화면("Welcome to TikTok"): 아래 팝업 및 중단 처리의 약관 게이트에 해당합니다.
4. 관심사 그리드("Choose what you like"): 왼쪽 하단의 Skip을 탭합니다. 관심사를 고르기 전에는 Next가 비활성화되어 있습니다.

App Tracking Transparency 프롬프트는 나중에 Profile을 처음 탭한 뒤 나타납니다. "Ask App Not to Track"을 탭합니다.

## 팝업 및 중단 처리
- 관심사 선택 화면: Skip을 탭합니다. "Swipe up" 안내: 위로 한 번 스와이프합니다.
- 알림 권한 요청: Don't allow를 탭합니다. 쿠키 배너: 선택 쿠키를 거부하는 옵션을 고릅니다.
- 로그인 또는 회원가입 시트: X로 닫습니다. 계정이 필요한 작업이라면 멈추고 사용자에게 확인합니다. 작업에서 계정 생성을 명시적으로 요청하고 필요한 정보를 제공한 경우에만 아래 가입 가이드를 따릅니다.
- 약관, Agree and continue, 생년월일 입력 프롬프트: 멈추고 사용자에게 확인합니다. 생년월일은 절대 임의로 입력하지 않습니다.
- Sponsored 또는 Ad 표시가 붙은 동영상, LIVE 카드, 상품이 달린 Shop 카드: 작업 대상이 아니면 스와이프해 넘깁니다. 요청받지 않은 상품을 열거나 구매하지 않습니다.

## 참고 가이드
- [references/sign-in-and-signup.ko.md](references/sign-in-and-signup.ko.md): 요청에 따라 iPhone에서 계정을 생성할 때 이메일 코드 칸, 생년월일 휠, 전화번호 화면을 다루는 안내입니다.

## 보고 전 확인
화면에 표시된 수치 그대로(예: 12.4K) 해당 동영상의 크리에이터 표시 이름(크리에이터 프로필을 직접 열어 확인한 경우에만 `@handle` 표기, 피드 표시 이름을 `@handle`로 적지 않음)과 캡션 첫머리를 함께 보고합니다.
