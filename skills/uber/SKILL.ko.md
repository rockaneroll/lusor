---
name: uber
description: Android와 iPhone용 Uber 앱을 열어 차량 옵션, 예상 요금, 이용 내역을 확인합니다. 예상 요금이나 도착 시간 조회, 차량 유형 비교, 지난 여정 확인과 로그아웃 시 표시되는 로그인 화면 처리에 사용합니다.
keywords: [uber, ride, taxi, car, fare, price, eta, pickup, dropoff, trip, uberx, comfort, 우버, 택시, 차량 호출, 요금, 도착 시간]
platform: [android, ios]
app_package: com.ubercab
bundle_id: com.ubercab.UberClient
---

# Uber

## 앱 실행
- Android에서는 `phone_open({app: "com.ubercab"})`, iPhone에서는 `phone_open({app: "com.ubercab.UberClient"})`로 앱을 엽니다.
- 실행 시 Uber가 위치 권한("Allow Uber to access this device's location?")을 요청할 수 있습니다. 작업에 기기 위치가 필요하지 않다면 Don't allow를 탭합니다. 위치가 필요하면 먼저 사용자에게 묻습니다.

## 로그아웃 상태
로그인된 계정이 없으면 Uber는 "Sign up or Log in with Uber" 제목의 "Welcome to Uber" 페이지로 열립니다. 비회원 옵션은 없습니다. 화면 구성은 다음과 같습니다.
- 국가 코드 선택기와 패스키 아이콘이 있는 전화번호 입력 칸
- 검은색 Continue 버튼, "or" 구분선, Continue with Google, Continue with Email
- 키보드가 하단 버튼들을 가릴 수 있으므로 모두 보려면 키보드를 닫습니다.

Uber가 필요한 작업에서 이 화면이 보이면 멈추고 사용자에게 로그인을 요청합니다. 전화번호, 이메일, 인증 코드, 비밀번호를 입력하거나 로그인 옵션을 임의로 선택하지 않습니다.

## 로그인된 상태
- 홈 화면에는 "Where to?" 검색창과 Ride 같은 서비스 바로가기가 있습니다. 하단 바에는 Home, Services, Activity, Account가 있으며 위치가 아니라 라벨로 탭을 선택합니다.
- 요금을 확인하려면 "Where to?"를 탭하고 출발지와 목적지를 입력해 일치하는 추천 항목을 선택합니다. 차량 목록에 각 차량 유형의 요금과 도착 시간이 표시됩니다.
- Activity에는 지난 여정과 예정된 여정이 나열됩니다. 여정을 열면 날짜, 경로, 요금을 볼 수 있습니다.

## 명시적 요청 없이 차량 호출 금지
- 차량 호출을 명시적으로 요청받은 경우에만 차량 목록 하단의 확인 버튼(예: Choose UberX 또는 Confirm)을 탭하고 결제 확인까지 완료합니다.
- 그 외에는 절대 확인 버튼을 탭하지 않습니다. 실제로 차량이 호출됩니다.
- 요청하지 않은 차량 호출 화면이 나타나면 실행을 멈추고 사용자에게 확인합니다.
- 요청 없이 결제 수단, 팁, Uber One 구독을 추가하지 않습니다.

## 보고 전 확인
화면에 표시된 그대로 각 차량 유형의 요금과 도착 시간을 보고합니다. 요청받지 않았다면 사용자의 집, 직장, 출발지 주소는 보고하지 않습니다.
