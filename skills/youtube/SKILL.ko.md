---
name: youtube
description: Android와 iPhone용 YouTube 앱에서 동영상과 Shorts를 검색, 시청하고 상세 정보를 읽습니다. 동영상이나 채널 찾기, 제목·조회수·좋아요·댓글 읽기, Shorts 탐색, 구독 목록 확인에 사용합니다.
keywords: [youtube, video, shorts, channel, subscribe, subscriptions, views, likes, comments, playlist, search youtube, 유튜브, 동영상, 쇼츠, 채널, 구독, 조회수, 댓글]
platform: [android, ios]
app_package: com.google.android.youtube
bundle_id: com.google.ios.youtube
---

# YouTube

## 앱 실행 및 이동
- Android에서는 `phone_open({app: "com.google.android.youtube"})`, iPhone에서는 `phone_open({app: "com.google.ios.youtube"})`로 앱을 엽니다.
- 하단 바에는 Home, Shorts, Create 버튼(+), Subscriptions, You가 있습니다. 위치가 아니라 라벨로 탭을 선택합니다.
- 검색은 오른쪽 상단의 돋보기 아이콘입니다. 검색어를 입력하고 Enter를 누릅니다. 결과 페이지 필터로 유형(Videos, Channels, Playlists), 업로드 날짜, 길이를 좁힐 수 있습니다.
- You 탭에는 시청 기록, 재생목록, Watch later, 계정 전환기가 있습니다.

## 동영상 시청
- 결과의 썸네일이나 제목을 탭해 플레이어를 엽니다. 플레이어 아래에 제목, 조회수, 업로드 날짜가 있으며 "more" 또는 제목을 탭하면 전체 설명이 열립니다.
- 제목 아래에 채널 이름과 Subscribe 버튼, 그 아래에 좋아요 수(엄지 위), Dislike, Share, Save 버튼 행이 배치됩니다.
- 그 아래에 접힌 댓글 상자가 있으며 탭하면 Top 또는 Newest 순으로 전체 댓글 목록이 열립니다.
- 동영상을 한 번 탭하면 컨트롤이 나타납니다. 중앙에 재생/일시정지, 하단에 탐색 막대와 시간, 오른쪽 하단에 전체 화면, 화질·속도·자막용 설정 톱니바퀴가 표시되며 몇 초 뒤 다시 숨겨집니다.
- 플레이어를 아래로 스와이프하면 미니 플레이어로 축소됩니다. 미니 플레이어를 탭하면 다시 열리고 X를 누르면 닫힙니다.

## 광고
- 광고에는 "Sponsored" 또는 "Ad"와 카운트다운이 표시됩니다. 오른쪽 하단에 "Skip" 또는 "Skip Ad"가 나타나면 탭합니다. 건너뛰기 버튼이 없으면 광고가 끝날 때까지 기다립니다.
- 광고 자체 링크나 "Visit advertiser" 버튼은 절대 탭하지 않습니다.

## Shorts
- 각 Short는 화면 전체를 채웁니다. 위로 스와이프하면 다음 영상으로, 아래로 스와이프하면 이전 영상으로 이동합니다.
- 왼쪽 하단: 채널 아바타, @handle, Subscribe 버튼, 그 아래 줄에 제목이나 캡션이 표시됩니다. 맨 아래 사운드 출처는 캡션이 아닙니다.
- 오른쪽 레일(위에서 아래로): 좋아요 수가 붙은 엄지 위, Dislike, 댓글 수가 붙은 말풍선, Share, Remix 순입니다. 숫자 대신 "Like"나 "Comment"로 적힌 버튼은 표시된 수치가 없다는 뜻입니다.
- 재생 중인 Short의 접근성 라벨은 비어 있거나 이전 상태일 수 있습니다. 현재 Short의 스크린샷에서 핸들, 캡션, 수치를 읽습니다.

## 팝업 및 중단 처리
- YouTube 로그인 프롬프트: 사용자 계정이 필요한 작업이 아니면 닫거나 "Not now"를 탭합니다. 계정이 필요하면 멈추고 사용자에게 확인합니다.
- 알림 권한 요청: "No thanks" 또는 Don't allow를 탭합니다.
- YouTube Premium 제안: "No thanks"를 탭하거나 닫습니다. 체험이나 구독을 절대 시작하지 않습니다.
- 개인정보 보호 또는 약관 화면("Before you continue to YouTube"): 멈추고 사용자에게 확인합니다.

## 보고 전 확인
화면에 표시된 수치 그대로(예: 1.2M views) 해당 동영상 제목 또는 Short 핸들과 함께 보고합니다.
