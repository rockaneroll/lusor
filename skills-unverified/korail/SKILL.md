---
name: korail
description: Look up KTX, ITX, and Mugunghwa train schedules, routes, fares, and seat availability in the KORAIL+ (코레일톡 / 코레일+) app on Android and iPhone. Strictly read-only lookup; forbids automated booking, seat sniping, rapid refresh polling, or scalping.
keywords: [korail, 코레일, 코레일톡, 코레일+, ktx, itx, train, 기차, schedule, 시간표, fare, 운임, seat availability, 좌석 조회, rail]
platform: [android, ios]
app_package: com.korail.talk
bundle_id: com.korail.KorailTalk
---

# KORAIL+ (코레일톡 / 코레일+)

## Opening and moving around
- Open the app with `phone_open({app: "com.korail.talk"})` on Android or `phone_open({app: "com.korail.KorailTalk"})` on iPhone.
- The home screen centers on 승차권 예매 (Ticket Lookup) with 출발 (Departure station), 도착 (Arrival station), 출발일 (Departure date and time), and 인원 (Passengers). Pick controls by label, not position.
- Close startup notices or service announcements with 닫기 (Close) or 확인 (OK).

## Core tasks
1. Tap 출발 (Departure) and 도착 (Arrival) to pick the origin and destination stations (for example 서울 Seoul, 부산 Busan, 동대구 Dongdaegu, 대전 Daejeon).
2. Select 출발일 (Departure date and time) and 인원 (Passenger count), then tap 열차 조회하기 (Search trains).
3. Filter by train type (전체 All, KTX, ITX-새마을, 무궁화) if requested.
4. Read each train row carefully: train type and number, departure and arrival times, 일반실 (Standard) and 특실/우등실 (First class) fare or availability status (예매 가능 Available, 매진 Sold out, 입석+좌석 Standing/Mixed).

## Guardrails and interruptions
- This skill stops at read-only schedule, route, train-type, fare, and seat-availability lookup. Hand off seat reservation (예매), checkout or payment (결제), sign-in (로그인), or touching existing tickets in 승차권 확인 (My Tickets) to the user rather than performing those actions even if asked.
- Never run automated ticket booking, seat sniping, rapid refresh polling, or scalping loops. Check availability once for the requested query and report what is shown.
- Tap Don't allow (허용 안 함) on notification or location prompts. Never enter membership numbers, phone numbers, passwords, or payment details.

## Before reporting
Report the origin, destination, date, train type and number, departure and arrival times, fare in KRW, and exact seat availability status shown on screen.
