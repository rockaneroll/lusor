---
name: baemin
description: Browse restaurants, menus, prices, delivery times, and delivery fees in the Baemin (배달의민족) app on Android and iPhone. Use for read-only food delivery lookup in South Korea, stopping before adding to cart, ordering, paying, or signing in.
keywords: [baemin, baedal, 배달의민족, 배민, food delivery, 배달, restaurant, menu, 메뉴, delivery fee, 배달팁, takeout, 포장]
platform: [android, ios]
app_package: com.sampleapp
bundle_id: com.jawebs.baedal
---

# Baemin (배달의민족)

## Opening and moving around
- Open the app with `phone_open({app: "com.sampleapp"})` on Android or `phone_open({app: "com.jawebs.baedal"})` on iPhone.
- First-run onboarding prompts for notification permission, required Location-Based Service terms, sign-up dismissal, and nationality plus Korean mobile number (guests without one select "I don't have one" then Confirm).
- Onboarding reaches a blocking "Search Address" gate ("Search by road or building name" or "Find by current location") with no skip control; stop and ask the user before entering an address.
- After an address is set, the top bar shows 배달 주소 (delivery address) and 검색 (search), and tabs include 배달 (Delivery), 배민1/알뜰배달 (Baemin1/Saver), 포장 (Pickup), 장보기/쇼핑 (Grocery), 찜 (Favorites), and 주문내역 (Orders). Pick controls by label.

## Core tasks
1. Tap 검색 (Search) or a category chip (치킨, 한식, 카페/디저트, 분식), enter the dish or restaurant, and submit.
2. Skip cards marked 광고 (Ad) unless asked for sponsored listings.
3. Open the matching store to read rating (별점), reviews (리뷰), minimum order (최소주문금액), delivery fee (배달팁), and ETA (배달 예상 시간).
4. Scroll 메뉴 (Menu) and check option prices without tapping 장바구니 담기 (Add to cart).

## Guardrails and interruptions
- Stay read-only. Stop and ask before entering a delivery address, tapping 장바구니 담기 (Add to cart), 주문하기 (Checkout), 결제하기 (Pay), applying coupons, or signing in (로그인).
- Dismiss popups with 닫기 (Close), 오늘 그만 보기 (Do not show today), or 나중에 (Later).
- Tap Don't allow (허용 안 함) on notification, tracking, or location prompts unless needed; ask before enabling location. Never enter phone numbers, passwords, passkeys, or payment details.

## Before reporting
Report the restaurant name, menu prices in KRW, minimum order, delivery fee, and ETA, or report stopping at the address gate.
