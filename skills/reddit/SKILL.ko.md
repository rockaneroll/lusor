---
name: reddit
description: Android와 iPhone용 Reddit 앱을 열고 콘텐츠를 읽습니다. Reddit 게시물, 커뮤니티(서브레딧), 댓글, 추천 수, 검색 작업과 로그아웃 시 표시되는 로그인 장벽을 인식하고 처리할 때 사용합니다.
keywords: [reddit, subreddit, community, post, comment, upvote, downvote, karma, search reddit, r/, 레딧, 서브레딧, 커뮤니티, 게시물, 댓글, 검색]
platform: [android, ios]
app_package: com.reddit.frontpage
bundle_id: com.reddit.Reddit
---

# Reddit

## 앱 실행
- Android에서는 `phone_open({app: "com.reddit.frontpage"})`, iPhone에서는 `phone_open({app: "com.reddit.Reddit"})`로 앱을 엽니다.

## 로그아웃 상태에서는 진입 불가
로그인된 계정이 없으면 Reddit은 "The most real place on the internet" 제목과 "Get Started", "I already have an account" 두 버튼만 있는 전체 화면 환영 페이지로 열립니다. 비회원, 건너뛰기, 탐색 옵션이 없으며 Android에서 Back을 누르면 앱이 종료됩니다.
- "Get Started"를 누르면 Continue with Google, Continue with phone number, Continue with email이 있는 "Get Started" 시트가 열립니다. iPhone 시트에는 Continue with Apple과 "I agree to get emails about cool stuff on Reddit" 토글이 추가됩니다.
- "I already have an account"를 누르면 제목이 "Log in"인 같은 시트가 열립니다. iPhone에서는 이메일 옵션이 "Use email or username"으로 표시됩니다.
- 두 시트 모두 하단의 Cancel을 누르면 환영 페이지로 돌아갑니다.
- Reddit 콘텐츠가 필요한 작업에서 이 화면이 보이면 멈추고 사용자에게 로그인을 요청합니다. 직접 로그인 옵션을 고르거나 이메일·전화번호·비밀번호를 입력하거나 계정을 만들지 않습니다. 이메일 수신 토글도 그대로 둡니다.

## 로그인된 상태
- 피드는 Home으로 열립니다. 하단 바에 주요 섹션이 있고 상단에 Search가 있습니다. 위치가 아니라 라벨로 선택합니다.
- 게시물을 찾으려면 Search를 열고 검색어를 입력한 뒤 Enter를 누릅니다. 결과는 Posts, Communities, Comments, People 등의 탭으로 나뉩니다.
- 게시물 카드에는 커뮤니티(r/name), 작성자, 제목, 위·아래 화살표 사이의 추천 수, 댓글 수가 표시됩니다. 제목을 탭하면 게시물과 댓글이 열립니다.
- 댓글은 스레드 형태입니다. 접힌 스레드나 "more replies"를 탭해 펼칩니다. 댓글 상단의 정렬 컨트롤로 순서를 바꿀 수 있습니다.

## 사용자 대신 임의 행동 금지
- 요청받지 않았다면 투표, 댓글 작성, 게시물 작성, 커뮤니티 가입, 채팅 메시지 전송, 어워드 부여를 하지 않습니다.
- NSFW 표시나 콘텐츠 경고가 있는 게시물은 열기 전에 멈추고 사용자에게 확인합니다.

## 팝업 및 중단 처리
- 알림 권한 요청: Don't allow를 탭합니다.
- 피드 위에 뜨는 앱 또는 계정 프롬프트: X 또는 "Not now"로 닫습니다.

## 보고 전 확인
화면에 표시된 수치 그대로(예: 1.2k) 게시물 제목과 커뮤니티 이름을 함께 보고합니다.
