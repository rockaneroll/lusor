---
name: kakaomap
description: Search places, read business details, and look up transit, walking, or driving routes in the KakaoMap (카카오맵) app on Android and iPhone. Use for read-only map and directions lookup in South Korea without starting navigation, writing reviews, or sharing location.
keywords: [kakaomap, kakao map, 카카오맵, map, 지도, directions, 길찾기, transit, 대중교통, bus, 버스, subway, 지하철, place, 맛집]
platform: [android, ios]
app_package: net.daum.android.map
bundle_id: net.daum.maps
---

# KakaoMap (카카오맵)

## Opening and moving around
- Open the app with `phone_open({app: "net.daum.android.map"})` on Android or `phone_open({app: "net.daum.maps"})` on iPhone.
- The top bar has the search field (장소, 버스, 지하철, 주소 검색 / Search places, buses, subways, addresses) and a directions button (길찾기).
- The bottom navigation bar holds visible tabs such as 홈 (Home), 대중교통 (Transit), 내비/주변 (Navigation/Nearby), 즐겨찾기 (Favorites), and 마이 (My). Pick controls by label, not position.
- Close any place sheet left open from an earlier session before starting a new search.

## Core tasks
1. Tap the search field, enter the place name, address, subway station, or bus number, and submit.
2. Pick the matching result from the list or map sheet and confirm the title at the top matches the requested place.
3. Read the rating (별점), review count (후기), category, address (주소), phone number, and operating hours (영업시간). Expand the hours row when full weekly hours are needed.
4. For routes, tap 길찾기 (Directions), enter origin (출발지) and destination (도착지), and select the requested mode: 대중교통 (Transit), 자동차 (Driving), 도보 (Walking), or 자전거 (Bike).

## Guardrails and interruptions
- Stay read-only. Never start live turn-by-turn navigation (안내 시작 / 길안내), post reviews or photos (후기 작성), edit place info, or share the phone's location (위치 공유) without explicit user approval.
- Tap Don't allow (허용 안 함) on location or notification prompts unless the task needs the phone's live location; if it does, ask the user first.
- Dismiss Kakao account sign-in prompts with 닫기 (Close) or 나중에 (Later) unless the task requires the user's account, in which case stop and ask.

## Before reporting
Report the place name with every value read from the screen (rating, review count, category, address, hours) or the exact route duration, transfers, fare, and distance for the requested travel mode.
