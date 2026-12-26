---
name: target
description: Android와 iPhone용 Target 앱에서 상품을 검색하고 비교합니다. Target 상품 찾기, 결과 필터링 및 정렬, 상품명·가격·할인가·평점·색상·픽업·배달·배송 옵션 확인에 사용합니다.
keywords: [target, shopping, product, search, price, sale, filter, sort, pickup, delivery, shipping, add to cart, 타깃, 쇼핑, 상품, 가격, 할인, 픽업, 배송]
platform: [android, ios]
app_package: com.target.ui
bundle_id: com.target.s2m.TargetApp
---

# Target

## 앱 실행 및 이동
- Android에서는 `phone_open({app: "com.target.ui"})`, iPhone에서는 `phone_open({app: "com.target.s2m.TargetApp"})`로 앱을 엽니다.
- 마지막에 보던 상품 페이지로 다시 열릴 수 있습니다. 로그인하지 않아도 검색할 수 있습니다.
- 하단 바에는 Discover, Buy Again, Wallet, Cart, My Target이 있습니다. 위치가 아니라 라벨로 탭을 선택합니다.

## 검색
1. Discover에서 검색창(옆에 Scan product 아이콘이 있음)을 탭합니다. Search 입력 칸, Scan product, "Recently searched" 목록이 있는 입력 화면이 열립니다.
2. 검색어를 입력하고 Enter를 누릅니다.
3. 결과 헤더에 검색어와 함께 "1,000+ results for"가 표시되고, 그 아래에 브랜드나 Deals 같은 바로가기 칩 행이 놓입니다.

## 필터 및 정렬
- Filter 칩을 누르면 "All filters" 시트가 열립니다(Category, Deals, Brand, Price, Sold by 및 상품별 추가 섹션). See results로 적용하고 Clear로 초기화합니다.
- Sort 칩을 누르면 "Sort by"가 열립니다(Relevance, Featured, Price: Low to High, Price: High to Low, Rating, Best selling, Newest). 하나를 고른 뒤 See results를 탭합니다.
- 두 시트 모두 Filter by Pickup, Filter by Delivery, Filter by Shipping 칩을 포함합니다.

## 상품 정보 읽기
- Sponsored 표시가 붙은 결과 카드가 먼저 나옵니다. 작업에서 허용하지 않았다면 스폰서 상품은 건너뜁니다.
- 각 카드에는 자체 Add to cart와 Favorite 버튼이 있습니다. 이 버튼들이 아니라 상품 이미지나 제목을 탭해 엽니다.
- 상품 페이지에는 제목, 별점과 리뷰 수, "In stock" 또는 "Online only" 같은 재고 표시줄이 나옵니다.
- 이미지 캐러셀 아래의 가격 블록에는 현재 가격, 취소선이 그어진 정가("reg"), "$7.50 off" 같은 할인 배지가 표시됩니다. 현재 가격을 보고하고 할인가인지 함께 밝힙니다.
- 그 아래에 색상이나 크기 선택 견본이 있으며, 선택된 항목이 현재 표시 중인 가격의 옵션입니다.
- 이어서 Pickup, Delivery, Shipping 수령 방식 블록이 각각 날짜와 함께 나옵니다. "Online only" 상품은 Shipping만 표시됩니다. 페이지에 표시된 블록만 보고합니다.
- 판매자가 Target이 아닌 경우 "Sold & shipped by"에 판매자 이름이 표시됩니다.

## 명시적 요청 없이 구매 금지
- 상품 구매를 명시적으로 요청받은 경우에만 Add to cart 또는 Buy now를 탭하고 체크아웃과 결제 확인까지 완료합니다.
- 그 외에는 절대 Add to cart, Buy now, 체크아웃을 누르지 않으며 멤버십이나 보증 플랜(protection plan)도 시작하지 않습니다.
- 요청하지 않은 구매 화면이 나타나면 실행을 멈추고 사용자에게 확인합니다.
- 실수로 상품이 장바구니에 담겼다면 Cart를 열어 해당 상품만 제거하고 이전 상태로 돌아왔는지 확인합니다.

## 팝업 및 중단 처리
- 로그인 프롬프트: 사용자 계정이 필요한 작업이 아니면 닫습니다. 계정이 필요하면 멈추고 사용자에게 확인합니다.
- 알림 또는 위치 권한 요청: 기기 위치가 필요한 작업이 아니라면 Don't allow 또는 Not now를 탭합니다.
