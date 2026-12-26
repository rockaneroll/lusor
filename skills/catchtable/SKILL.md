---
name: catchtable
description: Search restaurants, inspect menus, view ratings, and check available reservation times or waiting status in the CatchTable (캐치테이블) app on Android and iPhone. Use for read-only Korean dining discovery and availability lookup, stopping before booking, joining a waitlist, paying a deposit, or signing in.
keywords: [catchtable, 캐치테이블, restaurant, reservation, 예약, waitlist, 웨이팅, dining, 맛집, menu, table, fine dining]
platform: [android, ios]
app_package: co.kr.catchtable.android.catchtable_app
bundle_id: co.catchtable.m
---

# CatchTable (캐치테이블)

## Opening and moving around
- Open the app with `phone_open({app: "co.kr.catchtable.android.catchtable_app"})` on Android or `phone_open({app: "co.catchtable.m"})` on iPhone.
- The bottom bar holds visible tabs such as 홈 (Home), 검색 (Search), 웨이팅 (Waiting), 내 예약 (My Reservations), and 마이 (My). Pick tabs by label, not position.
- Event popups or promotional sheets often appear on launch. Close them with 닫기 (Close) or 오늘 보지 않기 (Hide today).

## Core tasks
1. Open 검색 (Search), type the restaurant name, neighborhood (such as 성수, 강남, 을지로), or cuisine, and submit.
2. Apply visible filter chips for date (날짜), party size (인원), time (시간), or price range (가격대) when the task specifies them.
3. Open the matching restaurant page to inspect rating (평점), review count (리뷰), cuisine type, location, business hours (영업시간), and menu prices (메뉴).
4. Check available reservation slots (예약 가능 시간) or live waiting count (현재 웨이팅 팀) without confirming a booking or joining a queue.

## Guardrails and interruptions
- Stay read-only by default. Always stop and ask the user before confirming a reservation (예약하기), paying a reservation deposit (예약금 결제), joining a waitlist (웨이팅 등록), canceling an existing booking, or signing in (로그인).
- Never enter personal details, phone numbers, identity verification codes, or payment cards.
- Tap Don't allow (허용 안 함) on notification or location prompts unless the task explicitly needs the phone's location; if it does, ask the user first.

## Before reporting
Report the restaurant name with each value read from the screen: location, rating, price or menu items, business hours, and the exact open reservation times or waiting count shown.
