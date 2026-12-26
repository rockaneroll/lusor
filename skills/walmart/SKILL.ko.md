---
name: walmart
description: Android와 iPhone용 Walmart 앱에서 상품을 검색하고 비교합니다. 상품 찾기, 결과 필터링 및 정렬, 상품 가격·평점·리뷰 수·배송 옵션 확인에 사용합니다.
keywords: [walmart, shop, product, search, price, rating, reviews, filters, sort, deals, delivery, pickup, cart, 월마트, 쇼핑, 상품, 가격, 필터, 정렬, 배송, 픽업]
platform: [android, ios]
app_package: com.walmart.android
bundle_id: com.walmart.electronics
---

# Walmart

## 앱 실행 및 이동
- Android에서는 `phone_open({app: "com.walmart.android"})`, iPhone에서는 `phone_open({app: "com.walmart.electronics"})`로 앱을 엽니다.
- 비회원으로 이용할 수 있습니다. 왼쪽 상단에 "Sign In" 링크가 있고 장바구니가 비어 있으면 로그아웃 상태입니다.
- 하단 바에는 Shop, My Items, Sparky, Services, Account가 있습니다. 위치가 아니라 라벨로 탭을 선택합니다. Sparky는 Walmart의 채팅 도우미이므로 요청받지 않았다면 사용하지 않습니다.

## 검색
1. Shop 화면의 검색창을 탭하고 검색어를 입력한 뒤 Enter를 누릅니다.
2. 결과 헤더에 개수가 표시됩니다. Android에서는 "1000+ Results", iPhone에서는 괄호 안 개수와 함께 Results for "query" 형태로 나옵니다.
3. 헤더 아래에 필터 알약 버튼(Filters, Brand, Get it fast, All deals)과 Savings, Get it today, Under $50 같은 바로가기 칩 행이 놓입니다.

## 필터 및 정렬
- 정렬은 별도 버튼이 아니라 Filters 시트 안에 있습니다. Sort by는 Best Match, Price: Low to High, Price: High to Low, Best Seller, Highly Rated, New Arrivals를 제공합니다.
- Filters 시트에는 Brand, Customer Rating, Availability, Deals와 상품 유형별 섹션도 있습니다. 원하는 섹션으로 이동하려면 시트를 스크롤합니다.
- 시트 하단의 결과 버튼으로 적용하고, 적용 후 결과 헤더와 선택된 필터 버튼을 다시 읽어 확인합니다.
- iPhone에서는 Filters 시트가 열려 있어도 뒤쪽 검색 결과가 접근성 트리에 남아 있습니다. 시트 내부의 컨트롤만 대상으로 선택합니다.

## 상품 정보 읽기
- 결과 카드에는 제목, 가격, 평점과 리뷰 수, 배송 안내 줄이 표시됩니다. Sponsored 표시가 붙은 결과가 먼저 나오므로 종류를 가리지 않고 첫 결과를 요청한 경우가 아니라면 건너뜁니다.
- 상품 페이지에서는 가격이 크게 표시되며 옆에 "Price when purchased online"이 붙습니다. 브랜드 링크 아래의 평점 줄에는 별, 괄호 안 평균 평점(예: (4.4)), 링크 형태의 리뷰 수가 표시됩니다.
- 가격 아래에 Delivery, pickup, shipping 옵션이 나열됩니다. 한 방식이 "Out of stock"이어도 다른 방식은 가능할 수 있으므로 작업에서 물은 옵션을 정확히 보고합니다.

## iPhone 주의사항
iPhone에서는 결과 카드를 탭했을 때 상품이 열리는 대신 장바구니에 담길 수 있습니다. 탭할 때마다 장바구니 숫자를 확인합니다. 실수로 담겼다면 장바구니를 열어 해당 상품만 삭제합니다. 기존에 사용자의 상품이 들어 있을 수 있으므로 이전 상태로 돌아왔는지 확인합니다.

상품 페이지에서는 탭 바 위에 Buy now와 Add to cart가 들어 있는 고정 바가 스크롤 중에도 계속 떠 있습니다. 구매 작업이 아니라면 이 영역 근처를 탭하지 않습니다.

## 명시적 요청 없이 구매 금지
- 상품 구매를 명시적으로 요청받은 경우에만 Add to cart 또는 Buy now를 탭하고 체크아웃으로 진행해 Place order로 결제 확인까지 완료합니다.
- 그 외에는 절대 Add to cart, Buy now, Continue to checkout, Place order를 누르지 않습니다.
- 요청하지 않은 구매 화면이 나타나면 실행을 멈추고 사용자에게 확인합니다.
- 요청받지 않았다면 Check Offer가 붙은 OnePay "As low as" 제안, Walmart+ 체험, 보증 플랜(protection plan) 체크박스는 건드리지 않습니다.

## 팝업 및 중단 처리
- 로그인 프롬프트: 사용자 계정이 필요한 작업이 아니면 닫습니다. 계정이 필요하면 멈추고 사용자에게 확인합니다.
- 위치 또는 알림 권한 요청: 필요하지 않다면 Don't allow를 탭합니다.
- 헤더에 배송 주소가 보일 수 있으나 보고하지 않습니다.

## 참고 가이드
- [references/filters-and-sort.ko.md](references/filters-and-sort.ko.md): 수령 방식 표시줄, 필터 알약 버튼, 2열 구조 Filters 시트 안내입니다.
- [references/product-page.ko.md](references/product-page.ko.md): 결과 카드를 안전하게 탭하는 방법, 상품 페이지 구성, 하단 바 안내입니다.

## 보고 전 확인
화면에 표시된 그대로 상품 제목, 가격, 평점, 리뷰 수를 보고합니다.
