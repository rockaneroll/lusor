---
name: instacart
description: Android와 iPhone용 Instacart 앱을 열고 로그인 장벽을 처리합니다. Instacart 매장, 식료품, 상품 가격, 배달 주문 작업에서 콘텐츠를 보기 전에 사용자 계정 로그인이 필요함을 안내할 때 사용합니다.
keywords: [instacart, groceries, grocery delivery, store, product, price, cart, order, sign in, 인스타카트, 식료품, 장보기, 배달, 매장, 가격, 로그인]
platform: [android, ios]
app_package: com.instacart.client
bundle_id: com.instacart.client
---

# Instacart

## 앱 실행
- `phone_open({app: "com.instacart.client"})`로 앱을 엽니다. Android와 iPhone의 앱 ID가 동일합니다.
- 앱이 열리면 개인/비즈니스 계정 전환 스위치와 회원가입·로그인 버튼이 있는 환영 화면이 나타납니다.

## 로그인 장벽
- 로그아웃 상태에서는 매장, 검색, 탭이 전혀 보이지 않으며 비회원 옵션이 없습니다. 환영 화면의 마트 로고들은 버튼이 아닙니다. 환영 화면에서 Back을 누르면 앱이 종료됩니다.
- 로그인 및 회원가입 화면에는 Email과 Phone number 탭, Continue with Google, Continue with Facebook이 있습니다.
- 작업에서 이메일·전화번호·비밀번호를 제공하고 로그인을 요청하지 않았다면 직접 입력하거나 계정을 선택하지 않습니다. 대신 멈추고 사용자에게 기기에서 직접 로그인해 달라고 요청합니다.
- 일회용 인증 코드나 기타 인증 단계는 사용자가 직접 완료해야 하므로 멈추고 넘깁니다.

## 로그인된 상태
- 탭하기 전에 화면에서 매장명, 배달 주소, 탭 라벨을 먼저 읽습니다. 매장마다 가격이 다르므로 각 가격과 함께 매장명을 반드시 보고합니다.
- 가격, 수수료, 배달 시간을 읽기 전에 배달 주소가 작업 조건과 일치하는지 확인합니다.

## 명시적 요청 없이 주문 금지
- 품목 주문을 명시적으로 요청받은 경우에만 장바구니에 담고 체크아웃을 거쳐 Place order로 결제 확인까지 진행합니다.
- 그 외에는 절대 Add to cart, Checkout, Place order를 누르지 않습니다.
- 요청하지 않은 주문 화면이 나타나면 실행을 멈추고 사용자에게 확인합니다.
- 저장된 주소나 결제 수단은 변경하지 않습니다.

## 팝업 및 중단 처리
- 알림 또는 위치 권한 요청: 기기 위치가 필요한 작업이 아니라면 Don't allow 또는 Not now를 탭합니다.
- 멤버십 또는 프로모션 제안: 닫습니다. 체험이나 구독을 절대 시작하지 않습니다.
