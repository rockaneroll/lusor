---
name: discord
description: Android와 iPhone용 Discord 앱을 열고 환영 화면과 Log In 화면을 처리합니다. Discord 서버, 채널, 메시지, 다이렉트 메시지 관련 작업에서 사용자 계정 로그인이 먼저 필요함을 안내할 때 사용합니다.
keywords: [discord, server, channel, message, direct message, dm, voice, friends, log in, register, 디스코드, 서버, 채널, 메시지, 로그인]
platform: [android, ios]
app_package: com.discord
bundle_id: com.hammerandchisel.discord
---

# Discord

## 앱 실행
- Android에서는 `phone_open({app: "com.discord"})`, iPhone에서는 `phone_open({app: "com.hammerandchisel.discord"})`로 앱을 엽니다.
- 로그아웃 상태에서는 "WELCOME TO DISCORD" 화면에 Register와 Log In 두 버튼만 나타납니다.

## 로그인 장벽
- Log In을 누르면 "Welcome back!" 화면이 열리며 Email or Phone Number 입력 칸, View Password 토글이 있는 Password 입력 칸, "Forgot your password?", "Use a password manager?", Log In 버튼, "Log in with Passkey"가 표시됩니다. 뒤로 화살표는 환영 화면으로 돌아갑니다.
- 로그인 전에는 Discord 내부 콘텐츠가 전혀 보이지 않으며 비회원 보기가 없습니다.
- 작업에서 계정 정보를 주고 로그인을 요청하지 않았다면 이메일, 전화번호, 비밀번호를 입력하거나 계정을 등록하거나 비밀번호 관리자·패스키를 사용하지 않습니다. 대신 멈추고 사용자에게 기기에서 직접 로그인해 달라고 요청합니다.
- CAPTCHA, 2단계 인증 코드, 이메일 확인은 사용자가 직접 완료해야 하므로 멈추고 사용자에게 넘깁니다.

## 로그인된 상태
- 탭하기 전에 화면에서 서버 목록, 채널 목록, 탭 라벨을 먼저 읽습니다. 서버 아이콘이 그림이나 이니셜만 보여 줄 수 있으므로 서버를 연 뒤 상단의 서버 이름을 확인합니다.
- 메시지를 보고할 때는 화면에 표시된 발신자, 채널, 시간을 함께 적습니다.

## 사용자 대신 임의 행동 금지
메시지 전송, 반응 추가, 음성 채널 참여, 서버 참가 또는 나가기, 친구 추가는 사용자 명의로 실행됩니다. 해당 위치에서 그 행동을 명시적으로 요청받은 경우에만 수행합니다. 요청 없이 서버 초대를 수락하거나 메시지 속 링크를 열지 않습니다.

## 팝업 및 중단 처리
- 알림 권한 요청: 알림이 필요한 작업이 아니면 Don't allow를 탭합니다.
- Nitro 구독 제안: 닫습니다. 체험이나 구독을 절대 시작하지 않습니다.
