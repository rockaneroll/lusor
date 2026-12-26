---
name: booking-com
description: Android와 iPhone용 Booking.com 앱에서 숙소를 검색하고 비교합니다. 목적지, 날짜, 인원으로 호텔이나 아파트를 찾고 가격, 평점, 예산으로 정렬·필터링하며 숙소 점수, 리뷰, 가격, 세금을 확인할 때 사용합니다.
keywords: [booking, booking.com, hotel, stay, property, rooms, dates, guests, sort, filter, budget, review score, price, taxes, 부킹닷컴, 호텔, 숙소, 예약, 필터, 정렬, 세금]
platform: [android, ios]
app_package: com.booking
bundle_id: com.booking.BookingApp
---

# Booking.com

## 앱 실행 및 이동
- Android에서는 `phone_open({app: "com.booking"})`, iPhone에서는 `phone_open({app: "com.booking.BookingApp"})`로 앱을 엽니다.
- 최초 실행 시 "Please turn on notifications" 창이 뜨면 "Not now"를 탭합니다. 이어지는 로그인 시트는 X로 닫아 비회원으로 탐색합니다.
- 상단 탭은 Stays, Flights, Car rental이고 하단 바에는 Search, Saved, Bookings, Sign in이 있습니다. 위치가 아니라 라벨로 탭을 선택합니다.

## 검색
1. Search 화면에서 Stays가 선택된 상태로 목적지 입력 칸을 탭하고 일치하는 추천 항목을 고릅니다.
2. 날짜 줄("Staying from ... until ...")을 탭해 체크인과 체크아웃 날짜를 설정합니다.
3. 객실·인원 줄("1 room, 2 adults, 0 children")을 탭해 숫자를 맞추고 다시 읽어 확인합니다.
4. Search를 탭합니다.
- 결과를 읽기 전에 결과 헤더(장소와 날짜) 및 숙소 개수를 확인합니다.

## 정렬, 필터 및 지도
- Sort를 누르면 "Sort by"가 열립니다(Our top picks, Price (low to high), Property rating (high to low), Guest Review Score, Distance From Downtown 등). 항목을 고르고 Apply를 탭합니다.
- Filter를 누르면 "Set your filters"가 열리며 "Your budget" 슬라이더, 개수가 표시된 Popular Filters와 추가 섹션이 있습니다. 하단에 조건에 맞는 숙소 수가 나오며 Show results로 적용하거나 Reset으로 초기화합니다.
- 헤더 아래의 빠른 칩(Hotels, Breakfast included, Very Good: 8+)은 각각 필터 하나를 적용합니다.
- Map은 결과를 지도에 표시하지만 지도가 빈 화면으로 뜰 수 있습니다. 가격과 숙소 이름은 목록에서 읽습니다.

## 숙소 정보 읽기
- 카드에는 숙소 이름, 리뷰 점수 배지(예: 6.6, Pleasant, 138 reviews), 도심까지의 거리, 객실 유형, 지정한 숙박 일수와 인원 기준 가격이 표시됩니다.
- "Current price" 옆에 취소선이 그어진 "Original price"가 있으면 할인 상품입니다. 세금은 별도로 표기됩니다(예: "+18 USD taxes and charges"). 요청한 기준의 가격을 보고하고 세금 포함 여부를 함께 밝힙니다.
- 숙소 사이에 끼어 있는 프로모션 카드(본인 확인, 신용카드 등)는 건너뜁니다.
- 카드를 탭해 숙소 페이지를 열면 제목, 점수, 주소, 사진, Property highlights, 체크인/체크아웃 정보와 객실 확인용 "See your options" 버튼이 나옵니다.

## 명시적 요청 없이 예약 금지
- 지정된 날짜의 객실 예약을 명시적으로 요청받은 경우에만 Select와 Reserve를 탭해 결제 확인까지 완료합니다.
- 그 외에는 절대 Select, Reserve, 결제 버튼을 탭하거나 예약을 시작하지 않습니다.
- 요청하지 않은 예약 화면이 나타나면 실행을 멈추고 사용자에게 확인합니다.

## 팝업 및 중단 처리
- 로그인 프롬프트는 X로 닫습니다. 사용자 계정이 필요한 작업이라면 멈추고 물어봅니다.
- 결제 방식이 노출 순서에 미치는 영향을 안내하는 닫기 가능 배너는 닫아도 됩니다.
