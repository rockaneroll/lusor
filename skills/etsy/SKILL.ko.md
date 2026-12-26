---
name: etsy
description: Android와 iPhone용 Etsy 앱에서 매물을 검색하고 비교합니다. 핸드메이드나 빈티지 상품 찾기, 가격·배송 등의 조건으로 필터링하기, 매물 제목·상점·가격·할인·리뷰 읽기에 사용합니다.
keywords: [etsy, handmade, vintage, listing, shop, seller, search, price, sale, filters, shipping, favorites, 엣시, 핸드메이드, 빈티지, 상점, 가격, 필터, 배송]
platform: [android, ios]
app_package: com.etsy.android
bundle_id: com.etsy.etsyforios
---

# Etsy

## 앱 실행 및 이동
- Android에서는 `phone_open({app: "com.etsy.android"})`, iPhone에서는 `phone_open({app: "com.etsy.etsyforios"})`로 앱을 엽니다.
- 로그인하지 않아도 검색과 매물 조회가 가능합니다.
- 하단 바에는 Home, Shop, Favorites, You, Cart가 있습니다. 위치가 아니라 라벨로 탭을 선택합니다.

## 검색
1. Home 상단의 검색창을 탭하고 검색어를 입력한 뒤 Enter를 누릅니다.
2. 결과 화면에 상품 개수(예: 10,000+ items)와 매물 그리드가 표시됩니다.

## 필터
- 결과 페이지에서 Filters를 탭합니다. 패널은 Sort by와 Etsy's best로 시작해 Category, Item type, Item format, Estimated delivery, Price, Shipping, Ships to, Ships from이 이어지며, 그 아래에는 상품에 따라 Material, Color, Occasion 같은 섹션이 나옵니다. 스크롤해 원하는 섹션으로 이동합니다.
- 패널 하단 버튼으로 필터를 적용한 뒤 결과 개수가 바뀌었는지 확인합니다.

## 매물 정보 읽기
- 매물의 사진이나 제목을 탭해 엽니다. 카드의 하트를 누르면 Favorites에 저장되므로 요청받지 않았다면 누르지 않습니다.
- 매물 페이지에는 가격, 제목, 상점 이름이 표시됩니다. 할인 상품은 현재 가격, 취소선이 그어진 기존 가격, 할인율(예: 50% off)을 보여 줍니다.
- 가격 끝에 "+"가 붙어 있으면 매물 옵션 중 최저가입니다. 크기, 색상, 맞춤 옵션을 선택하면 가격이 바뀝니다.
- 리뷰, 배송 정보, 상점 상세는 페이지 아래쪽에 있으므로 스크롤해 확인합니다.

## 명시적 요청 없이 구매 금지
- 상품 구매를 명시적으로 요청받은 경우에만 Add to cart 또는 Buy it now를 탭해 체크아웃과 결제 확인까지 진행합니다.
- 그 외에는 절대 Add to cart, Buy it now, 체크아웃을 누르지 않습니다.
- 요청하지 않은 구매 화면이 나타나면 실행을 멈추고 사용자에게 확인합니다.
- 요청 없이 판매자에게 메시지를 보내지 않습니다.

## 팝업 및 중단 처리
- 로그인 프롬프트: 사용자 계정이 필요한 작업이 아니면 닫습니다. 계정이 필요하면 멈추고 사용자에게 확인합니다.
- 알림 권한 요청: Don't allow 또는 Not now를 탭합니다.
