---
name: best-buy
description: Android와 iPhone용 Best Buy 앱에서 전자제품과 상품을 검색하고 비교합니다. 상품 찾기, 결과 필터링 및 정렬, 상품명·모델명·SKU·가격·평점·픽업 또는 배송 옵션 확인에 사용합니다.
keywords: [best buy, bestbuy, electronics, product, search, price, rating, reviews, filter, sort, pickup, shipping, open-box, 베스트바이, 전자제품, 상품, 가격, 필터, 정렬, 픽업, 배송]
platform: [android, ios]
app_package: com.bestbuy.android
bundle_id: com.bestbuy.buyapp
---

# Best Buy

## 앱 실행 및 이동
- Android에서는 `phone_open({app: "com.bestbuy.android"})`, iPhone에서는 `phone_open({app: "com.bestbuy.buyapp"})`로 앱을 엽니다.
- 로그인하지 않아도 검색할 수 있습니다.
- 하단 바에는 Home, Shop, Discover, Wallet, Account, Deals가 표시됩니다. 위치가 아니라 라벨로 탭을 선택합니다.

## 검색
1. 상단 헤더의 "Search Best Buy" 입력 칸을 탭하고 검색어를 입력합니다.
2. 입력 칸 아래에 실시간 추천어가 나타납니다. 별도 Search 버튼이 없으므로 입력한 검색어 그대로 실행하려면 Enter를 누릅니다.
3. 결과 페이지 제목에는 검색어와 괄호 안의 결과 개수가 표시됩니다.

## 필터 및 정렬
- 매장 및 배송 표시줄 아래의 "Filter & Sort"를 탭합니다. 옆의 빠른 칩(Brand, On Sale, Clearance 등)은 각각 단일 필터를 적용합니다.
- "Filter & Sort" 드로어 상단에는 정렬 옵션(Best Match, Best Selling, Best Discount, Price Low to High, Price High to Low, Customer Rating, New Arrivals)이 있고 그 아래 Brand, Category, Sold & shipped by 같은 필터 섹션이 이어집니다.
- 적용하려면 "See N results", 초기화하려면 "Clear all", 닫으려면 X를 탭합니다.

## 상품 정보 읽기
- 결과 상단에는 광고 배너와 "Featured products / Sponsored" 캐러셀이 나오며 첫 번째 결과도 Sponsored일 수 있습니다. 작업에서 허용하지 않았다면 스폰서 상품은 건너뜁니다.
- 각 결과 카드에는 인라인 Add to cart 버튼이 있습니다. 상품을 열려면 상품 제목을 탭합니다. "Best Selling" 같은 배지를 누르면 상품이 아니라 드로어가 열립니다.
- 상품 페이지는 제목, "Model:"과 "SKU:", 별점과 괄호 안 리뷰 수, "Sold by", 큰 글씨 가격 순서로 표시됩니다.
- "Customers are saying"은 개별 리뷰가 아니라 AI 리뷰 요약입니다. 인용할 때는 요약임을 명시합니다.
- 이어서 Pickup과 Shipping 재고 카드가 각각 가격 및 날짜와 함께 표시됩니다. 그 아래 매장 패널에 픽업 매장명과 재고가 나오지만, 기기 위치가 드러나므로 요청받지 않았다면 매장명이나 "Ship to" 코드는 보고하지 않습니다.
- "More options from Best Buy"에는 Open-Box 가격이 표시됩니다. 새 상품 가격과 구분해 보고합니다.
- 하단 고정 바에는 항상 가격과 Add to cart 버튼이 표시되며 Top, Product details, Reviews, Questions 탭으로 페이지 내 해당 섹션으로 이동합니다.

## 명시적 요청 없이 구매 금지
- 상품 구매를 명시적으로 요청받은 경우에만 장바구니에 담고 체크아웃과 결제 확인까지 완료합니다.
- 그 외에는 절대 Add to cart나 체크아웃을 누르지 않고, 멤버십이나 보증 플랜(protection plan)도 추가하지 않습니다.
- 요청하지 않은 구매 화면이 나타나면 실행을 멈추고 사용자에게 확인합니다.
- 실수로 상품이 장바구니에 담겼다면 장바구니를 열어 해당 상품만 삭제합니다. 기존에 사용자의 상품이 담겨 있을 수 있으므로 이전 상태로 돌아왔는지 확인합니다.

## 팝업 및 중단 처리
- 로그인 프롬프트: 사용자 계정이 필요한 작업이 아니면 닫습니다. 계정이 필요하면 멈추고 사용자에게 확인합니다.
- 알림 또는 위치 권한 요청: 기기 위치가 필요한 작업이 아니라면 Don't allow 또는 Not now를 탭합니다.
