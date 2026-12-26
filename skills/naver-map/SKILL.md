---
name: naver-map
description: Search places, read ratings, hours, and menus, and check transit, walking, or driving routes in the Naver Map (네이버 지도) app on Android and iPhone. Use for read-only Korean maps and directions lookup without starting navigation, writing reviews, or sharing location.
keywords: [naver map, naver-map, 네이버 지도, 네이버지도, map, 지도, directions, 길찾기, transit, 대중교통, subway, 지하철, bus, 버스, place, 영업시간]
platform: [android, ios]
app_package: com.nhn.android.nmap
bundle_id: com.nhncorp.NaverMap
---

# Naver Map (네이버 지도)

## Opening and moving around
- Open the app with `phone_open({app: "com.nhn.android.nmap"})` on Android or `phone_open({app: "com.nhncorp.NaverMap"})` on iPhone.
- The top bar has the search field (장소, 버스, 지하철, 주소 검색 / Search places, buses, subways, addresses) with category chips underneath (음식점 Restaurants, 카페 Cafes, 편의점 Convenience stores).
- The bottom navigation bar holds visible tabs such as 지도 (Map), 주변 (Nearby), 저장 (Saved), 대중교통 (Transit), 내비게이션 (Navigation), and MY. Pick controls by label, not position.
- Close any open place card left from a prior session before starting a new search.

## Core tasks
1. Tap the search field, type the place name, address, or station, and submit.
2. Select the matching entry and verify the place sheet header matches the requested location. Skip ads marked 광고 (Ad).
3. Read category, visitor review rating and count (방문자 리뷰, 블로그 리뷰), address (주소), phone number, and operating hours (영업시간). Tap the hours line to expand daily schedules and break times (브레이크타임).
4. For directions, tap 길찾기 (Directions), enter 출발 (Origin) and 도착 (Destination), and pick 대중교통 (Transit), 자동차 (Driving), 도보 (Walking), or 자전거 (Bike).

## Guardrails and interruptions
- Stay read-only. Never start live turn-by-turn navigation (안내 시작), submit reservations (예약), write reviews (리뷰 쓰기), save pins, or share the phone's own location without explicit user approval.
- Tap Don't allow (허용 안 함) on location or notification prompts unless the task needs the phone's current location; if it does, ask the user first.
- Dismiss Naver sign-in prompts unless the user's saved lists are required, in which case stop and ask.

## Before reporting
Report the place name with each value read (category, rating, review count, address, hours) or the exact transit/driving/walking duration, transfers, fare, and distance shown.
