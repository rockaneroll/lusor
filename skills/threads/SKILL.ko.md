---
name: threads
description: Android와 iPhone용 Instagram의 Threads 앱을 열고 콘텐츠를 읽습니다. 스레드, 답글, 좋아요·리포스트 수, 프로필 조회, Threads 검색과 로그아웃 시 표시되는 로그인 화면 처리에 사용합니다.
keywords: [threads, instagram threads, thread, post, reply, repost, like, profile, followers, feed, search threads, 스레드, 게시물, 답글, 리포스트, 프로필, 검색]
platform: [android, ios]
app_package: com.instagram.barcelona
bundle_id: com.burbn.barcelona
---

# Threads

## 앱 실행
- Android에서는 `phone_open({app: "com.instagram.barcelona"})`, iPhone에서는 `phone_open({app: "com.burbn.barcelona"})`로 앱을 엽니다.

## 로그아웃 상태에서는 진입 불가
로그인된 계정이 없으면 Android와 iPhone 모두 비회원 옵션이나 "Use without a profile" 옵션 없이 로그인 화면으로 열립니다. 화면에는 두 가지 버튼만 있습니다.
- Instagram 아이콘과 화살표가 붙은 큰 "Log in with Instagram" 버튼
- 하단의 회색 "Create Instagram account" 텍스트 버튼

Threads가 필요한 작업에서 이 화면이 보이면 멈추고 사용자에게 로그인을 요청합니다. 로그인이나 계정 생성 버튼을 직접 탭하거나 사용자명·코드·비밀번호를 입력하지 않습니다.

## 로그인된 상태
- 피드 상단에 For you와 Following이 표시됩니다. 하단 바에는 Home, Search, 새 스레드 작성 버튼, Activity, Profile이 있습니다. 위치가 아니라 라벨이나 아이콘 설명으로 탭을 선택합니다.
- 검색하려면 Search를 열고 검색어를 입력한 뒤 Enter를 누르거나 추천 항목을 탭합니다. 결과에는 프로필과 스레드가 포함됩니다.
- 스레드에는 아바타, 사용자명, 시간, 텍스트와 미디어, 그리고 좋아요·답글·리포스트·공유 버튼과 각 수치가 표시됩니다. 텍스트를 탭하면 스레드와 답글이 열립니다.
- 프로필에는 이름, 사용자명, 소개, 팔로워 수, Follow 버튼과 Threads, Replies, Reposts 탭이 표시됩니다.

## 사용자 대신 임의 행동 금지
- 요청받지 않았다면 게시물 작성, 답글, 리포스트, 인용, 좋아요, 팔로우, 메시지 전송을 하지 않습니다.
- 새 스레드 작성 버튼은 작성기를 엽니다. 실수로 열었다면 Cancel로 닫고 초안 삭제를 선택합니다.

## 팝업 및 중단 처리
- 알림 권한 요청: Don't allow를 탭합니다.
- Instagram 계정 연결 또는 전환 프롬프트: 멈추고 사용자에게 확인합니다.

## 참고 가이드
- [references/sign-in-and-guest-gates.ko.md](references/sign-in-and-guest-gates.ko.md): Android와 iPhone의 로그아웃 로그인 화면 구성과 대처 방법 안내입니다.

## 보고 전 확인
화면에 표시된 수치 그대로, 해당 스레드의 사용자명 및 본문 첫머리와 함께 각 값을 보고합니다.
