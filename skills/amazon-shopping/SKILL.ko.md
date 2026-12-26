---
name: amazon-shopping
description: Android와 iPhone용 Amazon Shopping 앱을 탐색하고 자동화합니다. Amazon 검색, 가격 필터링, 상품 탐색, 장바구니 담기, 결제 흐름을 다룰 때 사용합니다.
keywords: [amazon, shopping, buy, purchase, cart, add to cart, product, search amazon, price, price range, filters, deals, checkout, order, 아마존, 쇼핑, 상품, 장바구니, 가격 필터, 주문]
platform: [android, ios]
app_package: com.amazon.mShop.android.shopping
bundle_id: com.amazon.Amazon
---

# Amazon Shopping 앱 탐색 및 자동화

## 앱 실행
- 패키지: `com.amazon.mShop.android.shopping`
- 실행 호출: `open_app({ app: "com.amazon.mShop.android.shopping", activity: ".HomeActivity" })` (LAUNCHER 인텐트를 쓰려면 `activity`를 생략합니다.)
- 콜드 스타트에는 3~5초가 걸리므로 조작 전에 기다립니다.
- 왼쪽 하단의 Home 탭을 누르면 홈으로 돌아가고 페이지가 맨 위로 새로고침됩니다.

## 검색 흐름
1. 홈 화면 상단의 검색창(resource_id: `com.amazon.mShop.android.shopping:id/chrome_search_hint_view`)을 `tap`으로 탭합니다.
2. `type({ text: "<query>" })`로 검색어를 입력합니다(일반 텍스트, 인코딩 불필요). 이전 검색어를 지우려면 `clear: true`를 전달합니다.
3. `key({ keyCode: 66 })`으로 Enter를 누릅니다. 명시적으로 요구되지 않았다면 추천 검색어를 탭하지 않습니다.
4. 검색 결과가 로드될 때까지 **2~3초 기다립니다**. 결과는 스크롤 가능한 목록으로 표시됩니다.

## 검색 결과
- 상품 카드는 세로로 쌓여 있으며 각 카드에 제목, 가격, 평점, Prime 배지가 포함됩니다.
- 가격은 제목 아래 별도의 텍스트 뷰에 표시되는 경우가 많습니다.
- 같은 상품이 색상 옵션에 따라 여러 번 나타날 수 있습니다(예: "soundcore P20i"의 Black과 Blue가 별도 항목으로 표시). 고유 상품을 찾을 때는 목록 위치뿐 아니라 상품 제목을 확인합니다.
- 처음 1~2개 결과는 보통 **Sponsored**("Sponsored Ad" 접두사 표시)입니다. 스폰서 상품도 실제 상품이므로 탭해 상세 정보와 리뷰를 확인할 수 있지만, "Customers say" 요약 제공 여부는 상품마다 다릅니다.
- 결과 스크롤: `swipe({ startX: 540, startY: 1800, endX: 540, endY: 600, durationMs: 300 })` (위로 스와이프).

## 상품 상세 페이지
- 상품을 탭하면 상세 페이지가 1~2초 안에 로드됩니다.
- **Add to Cart** 버튼은 보통 첫 화면 아래에 있으므로 아래로 스크롤해 찾습니다.
- Add to Cart 리소스 ID: `com.amazon.mShop.android.shopping:id/add-to-cart-button`
- "Buy Now"는 바로 근처에 있으며 한 단계로 주문을 완료합니다. 사용자가 바로 구매를 요청한 경우에만 사용하고, 그렇지 않으면 장바구니에 담습니다.
- 상품 제목, 가격, 평점은 페이지 상단 부근에 표시됩니다.

## 장바구니
- 장바구니 아이콘은 대부분 화면의 오른쪽 상단에 있습니다.
- 리소스 ID: `com.amazon.mShop.android.shopping:id/chrome_action_bar_cart_count`
- 장바구니 페이지에서 품목 목록, 수량, 소계를 확인할 수 있습니다.

## "Customers Say" AI 요약
- 모든 상품에 AI가 생성한 "Customers say" 리뷰 요약이 있는 것은 아닙니다. 보통 리뷰가 많은 상품(5,000개 이상)에 나타나지만 고정 기준은 없습니다.
- 요약이 있는 경우 리뷰 섹션의 `aw-udpv3-customer-reviews_feature_div` 요소 안에 텍스트가 들어 있습니다.
- 리뷰 섹션을 확인했는데 요약이 없다면 "N/A"로 기록하고 끝없이 스크롤하지 않습니다.

## 리뷰로 이동하기
- 상품 페이지에서 리뷰 수(예: "98,305 Reviews")를 탭하면 새 페이지가 열리지 않고 같은 페이지 아래로 스크롤됩니다.
- 리뷰를 본 뒤 Back을 누르면 상품 페이지 상단이 아니라 검색 결과(SEARCH RESULTS)로 돌아갑니다. 이 동작을 감안해 이동합니다.
- 리뷰 섹션은 Details | Explore | Reviews | Top 탭 버튼을 사용합니다. "Customers say" 요약은 Reviews 탭 내용 아래에 표시됩니다.

## 자주 겪는 문제
- **팝업**: Amazon은 위치, 알림, 로그인 프롬프트를 자주 띄웁니다. `back`을 누르거나 "Not now" 또는 "Skip"을 탭해 닫습니다.
- **로딩 스피너**: 화면 이동 후 상태를 확인하기 전에 최소 2초 기다립니다.
- **바텀 시트**: "Choose your location"이나 배송 안내 시트가 화면을 가릴 수 있습니다. 아래 요소를 누르기 전에 먼저 닫습니다.
- **로그인 장벽**: Add to Cart, Checkout 같은 일부 작업은 로그인이 필요합니다. 로그인 화면이 나타나면 작업이 막힐 수 있습니다.

## 필터와 가격 범위
- 검색창 아래 필터 칩 중 작업 조건과 정확히 일치하는 항목(예: "Under $25" 또는 특정 브랜드)이 있으면 그 칩을 탭합니다. 슬라이더를 만질 필요가 없습니다.
- 일치하는 칩이 없으면 결과 페이지에서 결과 개수 옆의 Filters를 탭합니다. Prime & Delivery, Price & Deals, Customer Reviews, Brands 등의 섹션이 있는 시트가 열리며 스크롤해 원하는 섹션으로 이동합니다.
- Price & Deals에는 위나 옆에 최소·최대 가격이 표시되는 양쪽 핸들 가격 슬라이더와 All Discounts, Today's Deals 같은 할인 옵션이 있습니다.
- 슬라이더는 `phone_type`에 "20 to 60" 같은 범위 값을 넣어 설정합니다. 핸들을 손으로 드래그하지 않습니다.
- 양쪽 가격을 다시 읽어 확인합니다. 슬라이더는 고정 단위로 스냅되므로 경계값이 요청한 정확한 숫자 대신 반올림된 값에 맞출 수 있습니다. 스냅된 경계는 근사 범위로 취급하며, 화면에 표시된 범위를 그대로 보고하고 정확히 일치했다고 주장하지 않습니다.
- 시트 하단의 "Show N results" 버튼을 탭해 적용합니다. 결과를 읽기 전에 결과 페이지에 가격 필터가 적용됐는지 확인합니다.
- 입력이 두 번 실패하면 X로 시트를 닫고 조건에 가장 가까운 가격 칩을 사용한 뒤 적용할 수 있었던 범위를 보고합니다.

## iPhone
- `phone_open({app: "com.amazon.Amazon"})`로 엽니다.
- 검색창은 상단에, 하단 바에는 Home, You, Cart, Menu가 있습니다. 왼쪽 하단의 Home 탭을 누르면 홈으로 돌아가고 페이지가 맨 위로 새로고침됩니다. 검색, 결과, 필터, 상품 페이지는 위 단계를 따릅니다.
- 위의 리소스 ID와 키 코드는 Android 전용입니다. iPhone에서는 화면 라벨(Search Amazon, Add to Cart, Buy Now, Filters)로 각 컨트롤을 찾고 `phone_press({key: "Enter"})`로 검색을 제출합니다.
- 별도의 뒤로가기 키가 없으므로 `phone_back({})`으로 화면 왼쪽 상단의 뒤로 화살표를 탭합니다.

## 대기 시간 기준
- 앱 콜드 스타트: 3~5초
- 검색 결과 로드: 2~3초
- 상품 페이지 로드 및 Add to Cart 확인: 1~2초
- 페이지 스크롤 안정화: 500ms
