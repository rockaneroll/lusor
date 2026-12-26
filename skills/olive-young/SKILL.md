---
name: olive-young
description: Search K-beauty and health products, check prices, promotions, reviews, and nearby store stock in the Olive Young (올리브영) app on Android and iPhone. Use for read-only product and store availability lookup, stopping before adding to cart, ordering, paying, or signing in.
keywords: [olive young, olive-young, 올리브영, k-beauty, cosmetics, 화장품, skincare, 스킨케어, store stock, 매장 재고, today dream, 오늘드림, ranking, 랭킹]
platform: [android, ios]
app_package: com.oliveyoung
bundle_id: com.cjmall.iphone-oliveyoung
---

# Olive Young (올리브영)

## Opening and moving around
- Open the app with `phone_open({app: "com.oliveyoung"})` on Android or `phone_open({app: "com.cjmall.iphone-oliveyoung"})` on iPhone.
- The top bar has the search field (검색 / Search) and cart icon. Main tabs include 홈 (Home), 카테고리 (Category), 랭킹 (Ranking), 세일 (Sale), 오특 (Today's Deal), and 마이페이지 (My Page). Pick tabs by label, not position.
- Dismiss promotional popups or sale banners with 닫기 (Close) or 오늘 그만 보기 (Do not show today).

## Core tasks
1. Tap the search field or 랭킹 (Ranking), type the brand or product name (Korean or English), and submit.
2. Skip sponsored cards at the top of search results unless sponsored listings are requested. Apply visible filter or sort chips such as 인기순 (Popular), 판매순 (Best selling), 낮은가격순 (Lowest price), or 오늘드림 (Today Dream same-day delivery) when requested.
3. Open the matching product page to check the brand, full product name, selected option/shade (옵션), regular and sale price in KRW (정상가 / 판매가), promotion badges (세일, 1+1, 증정), rating, and review count (리뷰).
4. To check offline availability, tap 구매 가능 매장 찾기 (Find stores with stock) and search by neighborhood or store name without ordering pickup.

## Guardrails and interruptions
- Stay read-only by default. Always stop and ask the user before tapping 장바구니 (Add to cart), 바로구매 (Buy now), 오늘드림/픽업 주문 (Today Dream or Pickup checkout), paying (결제하기), or signing in (로그인).
- Tap Don't allow (허용 안 함) on notification, tracking, or location prompts unless store stock lookup explicitly needs the phone's location; if it does, ask the user first.
- Never enter CJ ONE credentials, phone numbers, or payment information.

## Before reporting
Report the brand, product name, selected option, regular and sale price in KRW, promotion badges, rating, review count, and any checked store stock status exactly as shown.
