---
name: expedia
description: Android와 iPhone용 Expedia 앱에서 숙소를 검색하고 비교합니다. 목적지, 날짜, 여행객 수로 호텔이나 숙소를 찾고 가격, 평점, 취소 정책으로 정렬·필터링하며 가격과 평점을 확인할 때 사용합니다.
keywords: [expedia, hotel, stay, home, vacation rental, travelers, dates, sort, filter, price, guest rating, flights, cars, packages, 익스피디아, 호텔, 숙소, 항공, 렌터카, 필터, 정렬]
platform: [android, ios]
app_package: com.expedia.bookings
bundle_id: com.expedia.bookings
---

# Expedia

## 앱 실행 및 이동
- `phone_open({app: "com.expedia.bookings"})`로 앱을 엽니다. Android와 iPhone의 앱 ID가 동일합니다.
- 로그인하지 않아도 검색할 수 있습니다.
- 하단 바에는 Home, Search, Trips, Inbox, Account가 있고 Home 상단에 Stays, Flights, Cars, Packages 카테고리가 있습니다. 위치가 아니라 라벨로 선택합니다.

## 숙소 검색
1. Home에서 Stays를 선택하고 "Where to" 입력 칸을 탭합니다.
2. 도시를 입력한 뒤 장소 이름(도시, 주, 국가)이 적힌 추천 항목을 탭합니다. "Search for" 줄을 누르면 그 문구 전체가 입력되므로 누르지 않습니다.
3. 날짜와 여행객 수를 설정하고 검색합니다.
- 결과를 읽기 전에 결과 헤더(장소와 개수, 예: 300+ properties)를 확인합니다.

## 정렬 및 필터
- 필터 칩 행 위에 Any, Hotels, Homes가 있고, 그 아래에 AI filters, All filters 버튼(텍스트 없는 아이콘), Price, Popular, Property cancellation options 칩이 가로로 배치됩니다. 마지막 칩까지 보려면 행을 옆으로 스와이프합니다.
- 결과 페이지에 별도 정렬 버튼이 없습니다. All filters를 열면 "Sort & Filter" 시트에 기본값이 Recommended for you인 "Sort by" 드롭다운이 있으며 Price: low to high, Price: high to low, Distance from downtown, Guest rating, Star rating을 고를 수 있습니다.
- Popular 칩은 정렬 메뉴가 아니라 "Popular filters"를 엽니다.
- 적용한 뒤 칩에 필터 개수가 표시되고 결과가 바뀌었는지 확인합니다.

## 숙소 정보 읽기
- 카드에는 사진, 숙소명, 지역, 투숙객 평점과 리뷰 수, 가격이 표시됩니다. 카드 라벨을 보고 1박 가격인지 총액인지, 세금이 포함됐는지 확인합니다.
- 카드를 탭하면 숙소 상세와 객실 목록이 열립니다.

## 명시적 요청 없이 예약 금지
- 지정된 날짜의 숙소 예약을 명시적으로 요청받은 경우에만 Reserve 또는 Book을 탭해 결제 확인까지 완료합니다.
- 그 외에는 절대 Reserve, Book, 결제 버튼을 탭하거나 예약을 시작하지 않습니다.
- 요청하지 않은 예약 화면이 나타나면 실행을 멈추고 사용자에게 확인합니다.

## 팝업 및 중단 처리
- 로그인 프롬프트: 사용자 계정이 필요한 작업이 아니면 닫습니다. 계정이 필요하면 멈추고 물어봅니다.
- 알림 또는 위치 권한 요청: 기기 위치가 필요한 작업이 아니라면 Don't allow 또는 Not now를 탭합니다.
