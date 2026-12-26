---
name: uber-eats
description: Android와 iPhone용 Uber Eats 앱을 열고 로그인 장벽을 처리합니다. Uber Eats 음식점, 메뉴, 식료품, 음식 배달 작업에서 콘텐츠를 보기 전에 사용자 계정 로그인이 필요함을 안내할 때 사용합니다.
keywords: [uber eats, ubereats, food delivery, restaurant, menu, order, delivery, groceries, sign in, 우버이츠, 음식 배달, 음식점, 메뉴, 주문, 로그인]
platform: [android, ios]
app_package: com.ubercab.eats
bundle_id: com.ubercab.UberEats
---

# Uber Eats

## 앱 실행
- Android에서는 `phone_open({app: "com.ubercab.eats"})`, iPhone에서는 `phone_open({app: "com.ubercab.UberEats"})`로 앱을 엽니다.
- 최초 실행 화면에 "Get started with Uber Eats"와 Continue 버튼이 표시됩니다. Continue를 누르면 "Sign up or Log in with Uber" 화면으로 이동합니다.

## 로그인 장벽
- 로그아웃 상태에서는 비회원 옵션, 닫기 버튼, 음식점, 검색, 탭 없이 로그인 화면만 표시됩니다.
- 로그인 화면에는 국가 코드가 붙은 전화번호 입력 칸, 패스키 버튼, Continue, Continue with Google, Continue with Email, Find my account가 있습니다.
- 작업에서 계정 정보를 주고 로그인을 요청하지 않았다면 전화번호·이메일·비밀번호를 입력하거나 계정을 선택하지 않습니다. 대신 멈추고 사용자에게 기기에서 직접 로그인해 달라고 요청합니다.
- 일회용 인증 코드나 기타 인증 단계는 사용자가 직접 완료해야 하므로 멈추고 넘깁니다.

## 로그인된 상태
- 홈 화면 상단에 배달 주소와 검색창이, 하단에 탭이 있습니다. 탭하기 전에 화면에서 각 라벨을 먼저 읽습니다.
- 가격, 수수료, 배달 시간을 읽기 전에 상단의 배달 주소가 작업 조건과 맞는지 확인합니다.
- 음식점 이름, 평점, 배달비, 배달 시간은 화면에 표시된 그대로 보고합니다.

## 명시적 요청 없이 주문 금지
- 품목 주문을 명시적으로 요청받은 경우에만 장바구니에 담고 체크아웃을 거쳐 Place order로 결제 확인까지 진행합니다.
- 그 외에는 절대 Add to cart, Checkout, Place order를 누르지 않습니다.
- 요청하지 않은 주문 화면이 나타나면 실행을 멈추고 사용자에게 확인합니다.
- 저장된 주소나 결제 수단은 변경하지 않습니다.

## 팝업 및 중단 처리
- 알림 또는 위치 권한 요청: 기기 위치가 필요한 작업이 아니라면 Don't allow 또는 Not now를 탭합니다.
- 멤버십 또는 프로모션 제안: 닫습니다. 체험이나 구독을 절대 시작하지 않습니다.
