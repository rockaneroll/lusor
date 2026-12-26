---
name: doordash
description: Android와 iPhone용 DoorDash 음식 배달 앱을 열고 탐색합니다. 음식점이나 매장 찾기, 메뉴·가격·배달비·배달 시간 읽기, 주문 확인과 로그아웃 시 표시되는 로그인 화면 처리에 사용합니다.
keywords: [doordash, door dash, food delivery, restaurant, menu, delivery fee, delivery time, order, takeout, grocery, dasher, 도어대시, 음식 배달, 음식점, 메뉴, 배달비, 주문]
platform: [android, ios]
app_package: com.dd.doordash
bundle_id: doordash.DoorDashConsumer
---

# DoorDash

## 앱 실행
- Android에서는 `phone_open({app: "com.dd.doordash"})`, iPhone에서는 `phone_open({app: "doordash.DoorDashConsumer"})`로 앱을 엽니다.

## 로그아웃 상태
로그인된 계정이 없으면 DoorDash는 바로 로그인 화면을 띄웁니다. 화면 구성은 다음과 같습니다.
- +1 국가 코드 드롭다운이 있는 전화번호 입력 칸, "Use email instead", Continue 버튼
- Continue with Google, Continue with Facebook, Continue with Apple
- 하단의 "Search Nearby" 버튼("Browse as guest"라는 버튼은 없음)

## Search Nearby 주의사항
"Search Nearby"가 유일한 비회원 경로이지만 로드되지 않을 수 있습니다.
- Android에서는 탭, 주소 표시줄, 검색창 없이 빨간 로딩 스피너가 도는 빈 흰 화면이 약 20초 동안 나타날 수 있습니다. 최대 20초까지 한 번만 기다립니다.
- iPhone에서는 "Whoops" 시트("The data couldn't be read because it isn't in the correct format.")가 뜰 수 있습니다. OK를 탭합니다.

홈 화면이 로드되지 않으면 멈추고 DoorDash 사용을 위해 로그인이 필요하다고 사용자에게 알립니다. Search Nearby를 반복해서 누르지 않습니다.

전화번호, 이메일, 인증 코드, 비밀번호를 입력하거나 로그인 옵션을 임의로 선택하지 않습니다. 작업에 사용자 계정이 필요하면 멈추고 로그인을 요청합니다.

## 로그인된 상태
- 홈 화면에는 상단 배달 주소, 검색창, 카테고리 칩, 매장 목록이 표시됩니다. 하단 바에는 Home, Search, Orders 같은 주요 섹션이 있으며 위치가 아니라 라벨로 탭을 선택합니다.
- 가격이나 배달 시간을 읽기 전에 상단 배달 주소를 확인합니다. 요청 없이 주소를 바꾸지 않으며, 주소를 보고서에 적지 않습니다.
- 매장 카드에는 매장명, 평점, 배달 시간, 배달비가 표시됩니다. 매장을 열면 메뉴, 항목별 가격, 추가 수수료나 최소 주문 금액을 확인할 수 있습니다.

## 명시적 요청 없이 주문 금지
- 품목 주문을 명시적으로 요청받은 경우에만 장바구니에 담고 체크아웃을 거쳐 Place order로 결제 확인까지 진행합니다.
- 그 외에는 절대 Add to cart, Checkout, Place order를 누르지 않습니다.
- 요청하지 않은 주문 화면이 나타나면 실행을 멈추고 사용자에게 확인합니다.
- 요청 없이 DashPass 체험이나 구독을 시작하지 않습니다.

## 팝업 및 중단 처리
- 위치 권한 요청: 작업에 기기 위치가 필요하지 않다면 Don't allow를 탭합니다. 위치가 필요하면 먼저 사용자에게 묻습니다.
- 알림 권한 요청: Don't allow를 탭합니다.

## 참고 가이드
- [references/sign-in-and-guest-gates.ko.md](references/sign-in-and-guest-gates.ko.md): 로그아웃 화면 구성과 각 플랫폼에서 Search Nearby가 실패하는 방식 안내입니다.

## 보고 전 확인
평점, 배달 시간, 수수료 등 화면에서 읽은 모든 값을 해당 매장 이름과 함께 화면 표시 그대로 보고합니다.
