---
name: x
description: Android와 iPhone용 X(구 Twitter) 앱을 열고 콘텐츠를 읽습니다. 게시물, 프로필, 답글, 좋아요·리포스트 수 읽기, X 검색, 트렌드 확인과 로그아웃 시 표시되는 로그인 화면 처리에 사용합니다.
keywords: [x, twitter, tweet, post, repost, retweet, reply, like, profile, followers, timeline, trends, search x, 엑스, 트위터, 트윗, 게시물, 리포스트, 타임라인, 트렌드]
platform: [android, ios]
app_package: com.twitter.android
bundle_id: com.atebits.Tweetie2
---

# X

## 앱 실행
- Android에서는 `phone_open({app: "com.twitter.android"})`, iPhone에서는 `phone_open({app: "com.atebits.Tweetie2"})`로 앱을 엽니다.
- Android 최초 실행 시 알림 권한을 요청할 수 있습니다. Don't allow를 탭합니다.

## iPhone 최초 실행
iPhone에서 X는 처음에 "All notifications", "Only important", Next가 있는 "Never miss a moment" 알림 화면으로 열립니다. 지나가려면 Next를 두 번 눌러야 합니다.
1. Next를 탭합니다. 시스템 알림 권한 창이 뜨면 Don't Allow를 탭합니다.
2. X가 "Never miss a moment"로 돌아오며 "All notifications Tap to fix"가 표시됩니다. 이 문구는 무시하고 Next를 다시 탭합니다.
3. "See what's happening" 환영 화면이 열립니다.

## 로그아웃 상태에서는 공개 피드 없음
로그인된 계정이 없으면 X는 "See what's happening" 문구와 로그인 옵션만 있는 환영 화면으로 열립니다. Android 화면 구성은 다음과 같습니다.
- 텍스트 라벨 없이 아이콘만 있는 Google 버튼과 이메일 버튼
- "Continue with Phone" 버튼
- 하단의 "Login with username" 바 및 Terms, Privacy Policy, Cookie Use 링크

iPhone에서도 같은 화면에 "Continue with Phone"과 기타 계정 로그인 옵션만 있으며 비회원 옵션은 없습니다.

X가 필요한 작업에서 이 화면이 보이면 멈추고 사용자에게 로그인을 요청합니다. 직접 로그인 옵션을 고르거나 전화번호, 이메일, 사용자명, 인증 코드, 비밀번호를 입력하지 않습니다.

## 로그인된 상태
- 홈 타임라인 상단에 For you와 Following 두 탭이 있고, 하단 바에는 Home, Search, 알림, 메시지 등이 있습니다. 위치가 아니라 라벨이나 아이콘 설명으로 탭을 선택합니다.
- 검색하려면 Search를 열고 검색어를 입력한 뒤 Enter를 누릅니다. 결과는 Top, Latest, People, Media 등의 탭으로 나뉩니다.
- 게시물에는 표시 이름, @handle, 시간, 본문과 미디어, 그리고 답글·리포스트·좋아요·조회수 행이 표시됩니다. 게시물 본문을 탭하면 답글과 함께 열립니다.
- 프로필에는 이름, @handle, 소개, Following과 Followers 수, Follow 버튼, Posts·Replies·Media 탭이 표시됩니다. 고정 게시물이 맨 위에 옵니다.

## 사용자 대신 임의 행동 금지
- 요청받지 않았다면 게시물 작성, 답글, 리포스트, 인용, 좋아요, 북마크, 팔로우, 차단, 메시지 전송을 하지 않습니다.
- Premium 구독을 절대 시작하지 않습니다. 제안 창은 X 또는 "Not now"로 닫습니다.
- 민감한 콘텐츠 경고가 붙은 게시물은 열기 전에 멈추고 사용자에게 확인합니다.

## 참고 가이드
- [references/sign-in-and-guest-gates.ko.md](references/sign-in-and-guest-gates.ko.md): iPhone 알림 온보딩과 각 플랫폼의 로그아웃 환영 화면 대처 방법 안내입니다.

## 보고 전 확인
화면에 표시된 수치 그대로(예: 12.4K) 해당 게시물의 @handle 및 본문 첫머리와 함께 각 값을 보고합니다.
