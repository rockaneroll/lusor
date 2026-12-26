---
name: coupang
description: Search products, compare prices, check Rocket Delivery badges, and read reviews in the Coupang (쿠팡) app on Android and iPhone. Use for read-only shopping research in South Korea, stopping before adding to cart, buying, paying, changing Rocket Wow membership, or signing in.
keywords: [coupang, 쿠팡, shopping, 쇼핑, rocket delivery, 로켓배송, rocket fresh, 로켓프레시, price, 가격, product, review, 리뷰]
platform: [android, ios]
app_package: com.coupang.mobile
bundle_id: com.coupang.Coupang
---

# Coupang (쿠팡)

## Opening and moving around
- Open the app with `phone_open({app: "com.coupang.mobile"})` on Android or `phone_open({app: "com.coupang.Coupang"})` on iPhone.
- On first run, choose Korean language if prompted. Close launch banners or event modals with 닫기 (Close) or 나중에 (Later). If a startup event modal redirects to a Chrome sign-in page, return to Coupang and dismiss it instead of signing in.
- The top bar has the search box (쿠팡에서 검색하세요 / Search Coupang). Bottom tabs include 카테고리 (Category), 검색 (Search), 홈 (Home), 마이쿠팡 (My Coupang), and 장바구니 (Cart). Pick controls by label.

## Core tasks
1. Tap the search box, enter the product or brand, and submit.
2. Skip cards marked 광고 (Ad) unless asked for sponsored listings. Apply filters or sorts like 로켓배송 (Rocket Delivery), 낮은가격순 (Lowest price), or 쿠팡 랭킹순 (Coupang ranking) when requested.
3. Open a matching product to read title, option (옵션), unit price (단위가격), KRW price, delivery badge (로켓배송, 로켓직구, 무료배송), and arrival date (도착 예정).
4. Scroll to 상품평 (Reviews) or 상품정보 (Product details) for rating, review count, and specs.

## Guardrails and interruptions
- Stay read-only. Stop and ask before tapping 장바구니 담기 (Add to cart), 바로구매 (Buy now), 결제하기 (Pay), starting 와우 멤버십 (Rocket Wow), or signing in (로그인).
- Never read or report saved addresses or payment methods in 마이쿠팡 (My Coupang) unless asked.
- Tap Don't allow (허용 안 함) on notification or tracking prompts. Never enter credentials or verification codes.

## Before reporting
Report product title, selected option, KRW price, unit price, delivery badge, arrival date, rating, and review count as displayed.
