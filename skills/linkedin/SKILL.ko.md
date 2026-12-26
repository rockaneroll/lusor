---
name: linkedin
description: Android와 iPhone용 LinkedIn 앱을 열고 로그인 장벽을 처리합니다. LinkedIn 프로필, 채용 공고, 게시물, 메시지, 피드 작업에서 콘텐츠를 보기 전에 사용자 계정 로그인이 필요함을 안내할 때 사용합니다.
keywords: [linkedin, profile, jobs, job search, feed, post, connections, messaging, network, sign in, 링크드인, 프로필, 채용, 구직, 메시지, 로그인]
platform: [android, ios]
app_package: com.linkedin.android
bundle_id: com.linkedin.LinkedIn
---

# LinkedIn

## 앱 실행
- Android에서는 `phone_open({app: "com.linkedin.android"})`, iPhone에서는 `phone_open({app: "com.linkedin.LinkedIn"})`로 앱을 엽니다.
- 로그아웃 상태에서는 로그인 버튼 두 개, "or" 구분선, 가입 링크, 프로모션 캐러셀, 법적 약관 문구가 있는 환영 화면으로 열립니다. 검색창과 탭은 없습니다.

## 로그인 장벽
- 로그인 없이는 탐색할 수 없습니다. 프로모션 캐러셀의 링크는 광고이며 진입 경로가 아닙니다.
- 작업에서 계정 정보를 주고 로그인을 요청하지 않았다면 직접 로그인·가입하거나 이메일, 전화번호, 비밀번호를 입력하지 않습니다. 대신 멈추고 사용자에게 기기에서 직접 로그인해 달라고 요청합니다.
- 인증 코드, 보안 확인, CAPTCHA는 사용자가 직접 완료해야 하므로 멈추고 넘깁니다.

## 로그인된 상태
- 탭하기 전에 화면 하단의 탭 라벨과 상단의 검색창을 먼저 읽습니다.
- 인물 정보는 이름·헤드라인·회사, 채용 공고는 직무명·회사·근무지를 화면에 표시된 그대로 보고합니다.

## 사용자 대신 임의 행동 금지
Connect, Follow, Message, Post, Like, Easy Apply, Apply는 사용자 명의로 실행됩니다. 특정 인물·게시물·공고에 그 행동을 명시적으로 요청받은 경우에만 탭합니다. 프로필을 열면 상대방에게 조회 알림이 갈 수 있으므로 작업에 꼭 필요한 프로필만 엽니다.

## 팝업 및 중단 처리
- 알림 또는 연락처 권한 요청: Don't allow 또는 Not now를 탭합니다.
- Premium 제안: 닫습니다. 체험이나 구독을 절대 시작하지 않습니다.
