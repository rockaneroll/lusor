---
name: slack
description: Android와 iPhone용 Slack 앱을 열고 인트로 화면과 워크스페이스 로그인 화면을 처리합니다. Slack 채널, 메시지, 스레드, 다이렉트 메시지 읽기 작업에서 사용자 워크스페이스 로그인이 먼저 필요함을 안내할 때 사용합니다.
keywords: [slack, workspace, channel, message, thread, direct message, dm, mentions, sign in, 슬랙, 워크스페이스, 채널, 메시지, 스레드, 로그인]
platform: [android, ios]
app_package: com.Slack
bundle_id: com.tinyspeck.chatlyio
---

# Slack

## 앱 실행
- Android에서는 `phone_open({app: "com.Slack"})`, iPhone에서는 `phone_open({app: "com.tinyspeck.chatlyio"})`로 앱을 엽니다.
- 로그아웃 상태에서는 "Picture this: a messaging app, but built for work." 문구와 "Go on...", "Sign in" 두 버튼이 있는 시작 화면이 나타납니다. 바로 로그인 화면으로 가려면 "Sign in"을 탭합니다.
- "Go on..."을 누르면 4장짜리 인트로가 재생됩니다. 이 경우 "Skip intro"를 누른 뒤 Get Started를 탭합니다.

## 로그인 장벽
- "Sign in" 화면은 "Enter your email" 입력과 기타 로그인 옵션을 보여 줍니다. 로그인 전에는 워크스페이스 내용이 전혀 표시되지 않습니다.
- 작업에서 계정 정보를 주고 로그인을 요청하지 않았다면 이메일이나 비밀번호를 입력하거나 워크스페이스·계정을 고르지 않습니다. 대신 멈추고 사용자에게 기기에서 직접 로그인해 달라고 요청합니다.
- 매직 링크, 이메일 인증 코드, SSO(단일 로그인) 페이지는 사용자가 직접 완료해야 하므로 멈추고 넘깁니다.

## 로그인된 상태
- 내용을 읽기 전에 상단의 워크스페이스 이름이 작업과 일치하는지 확인합니다. 사용자가 여러 워크스페이스에 속해 있을 수 있습니다.
- 탭하기 전에 화면에서 탭 라벨과 채널 목록을 먼저 읽습니다. 스레드는 메시지 아래의 답글 수를 탭해 엽니다.
- 메시지를 보고할 때는 화면에 표시된 발신자, 채널, 시간을 함께 적습니다.

## 사용자 대신 임의 행동 금지
메시지 전송, 반응 추가, 채널 참가 또는 나가기, 내용 수정·삭제는 사용자 명의로 실행됩니다. 해당 위치에서 그 행동을 명시적으로 요청받은 경우에만 수행합니다. 사용자의 상태나 알림 설정은 변경하지 않습니다.

## 팝업 및 중단 처리
- 알림 권한 요청: 알림이 필요한 작업이 아니면 Don't allow를 탭합니다.
