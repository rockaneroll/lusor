---
name: ebay
description: Android와 iPhone용 eBay 앱에서 매물을 검색하고 비교합니다. 상품 찾기, 결과 필터링 및 정렬, 매물 제목·가격·배송비·예상 배송일·상품 상태·판매자 확인에 사용합니다.
keywords: [ebay, listing, item, auction, buy it now, bid, price, shipping, condition, seller, watchlist, search ebay, 이베이, 경매, 입찰, 상품, 가격, 배송비, 중고]
platform: [android, ios]
app_package: com.ebay.mobile
bundle_id: com.ebay.iphone
---

# eBay

## 앱 실행 및 이동
- Android에서는 `phone_open({app: "com.ebay.mobile"})`, iPhone에서는 `phone_open({app: "com.ebay.iphone"})`로 앱을 엽니다.
- 비회원으로도 이용할 수 있습니다. 로그아웃 상태에서는 My eBay에 Sign in 버튼이 보입니다.
- 하단 바에는 Home, My eBay, Search, Inbox, Selling이 있습니다. 위치가 아니라 라벨로 탭을 선택합니다.
- 이전 세션의 상품 페이지가 그대로 열릴 수 있으므로 새 검색을 시작하기 전에 Home이나 Search로 돌아갑니다.

## 검색
1. 검색창을 탭하고 검색어를 입력한 뒤 Enter를 누릅니다.
2. 결과 헤더에 결과 개수와 함께 Filter, Sort, Price, Condition 컨트롤이 표시됩니다.
3. Sort를 열면 기본값이 Best Match인 시트가, Filter를 열면 세부 옵션 드로어가 나타납니다. 둘 중 하나를 변경한 뒤 헤더를 다시 읽어 반영 여부를 확인합니다.
- 매물 위와 사이에 Sponsored 블록이 끼어 있습니다. 종류를 가리지 않고 첫 번째 결과를 요청한 경우가 아니라면 건너뜁니다.

## 매물 정보 읽기
- 결과 카드에는 제목, 가격, 배송비, 상태가 표시됩니다. 제목이나 사진을 탭해 매물을 엽니다.
- 매물 페이지에서는 제목과 판매자 줄 아래 별도 행에 가격이 나오고, 그 아래에 배송비, 예상 배송일, 현지 픽업 여부, Condition 행이 표시됩니다.
- 결과 카드의 상태와 매물 페이지의 상태가 다를 수 있습니다(예: 카드에는 "New other", 페이지에는 "Open box"). 매물 페이지의 Condition 행을 기준으로 보고합니다.
- 경매 매물은 고정가 대신 현재 입찰가, 입찰 횟수, 남은 시간을 보여 줍니다.

## 명시적 요청 없이 구매 금지
- 상품 구매를 명시적으로 요청받은 경우에만 Buy It Now 또는 Add to cart를 사용해 체크아웃과 결제 확인을 완료합니다.
- 경매 입찰을 명시적으로 요청받은 경우에만 지정된 한도 내에서 Place bid를 사용합니다. 입찰만 요청받았는데 Buy It Now를 누르거나 즉시 구매·결제를 완료하지 않습니다.
- 가격 제안을 명시적으로 요청받은 경우에만 지정 금액으로 Make offer를 사용합니다. 즉시 구매나 요청하지 않은 결제는 진행하지 않습니다.
- 그 외에는 절대 Buy It Now, Add to cart, Place bid, Make offer를 누르지 않으며, 요청하지 않은 구매·입찰·제안·결제 화면이 뜨면 멈추고 사용자에게 확인합니다.
- 요청하지 않았다면 보증 플랜(protection plan) 추가 옵션은 체크하지 않습니다.
- Add to Watchlist는 사용자 계정에 상품을 저장하므로 요청받은 경우에만 탭합니다.

## 팝업 및 중단 처리
- 로그인 프롬프트: 사용자 계정이 필요한 작업이 아니면 닫습니다. 계정이 필요하면 멈추고 물어봅니다.
- 알림 또는 쿠키 프롬프트: Don't allow를 탭하거나 선택 쿠키를 거부하는 옵션을 고릅니다.

## 보고 전 확인
매물 페이지에 표시된 그대로 매물 제목, 가격, 배송비, 예상 배송일, 상태를 보고합니다. 요청받지 않았다면 판매자나 상품 위치는 보고하지 않습니다.
