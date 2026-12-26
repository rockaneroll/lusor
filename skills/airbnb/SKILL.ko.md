---
name: airbnb
description: Android와 iPhone용 Airbnb 앱에서 숙소를 검색하고 비교합니다. 목적지, 날짜, 인원으로 숙소를 찾거나 가격과 편의시설로 필터링하고, 숙소 가격과 평점, 상세 정보를 읽거나 지도와 목록 보기를 전환할 때 사용합니다.
keywords: [airbnb, stay, rental, vacation rental, listing, book, dates, guests, price range, filters, map, wishlist, 에어비앤비, 숙소, 예약, 필터, 가격 범위, 위시리스트]
platform: [android, ios]
app_package: com.airbnb.android
bundle_id: com.airbnb.app
---

# Airbnb

## 앱 실행 및 이동
- Android에서는 `phone_open({app: "com.airbnb.android"})`, iPhone에서는 `phone_open({app: "com.airbnb.app"})`로 앱을 엽니다.
- 하단 바에는 Explore, Wishlists, Trips, Messages, Profile(로그아웃 상태에서는 Log in)이 표시됩니다. 위치가 아니라 라벨로 탭을 선택합니다.
- Explore 탭은 검색창("Where to?" 또는 "Start your search")과 그 아래 카테고리 아이콘으로 열립니다.

## 검색
1. 검색창을 탭합니다. 검색 시트는 Where, When, Who 세 단계로 구성됩니다.
2. Where: 목적지를 입력하고 일치하는 추천 항목을 탭합니다. 반드시 추천 항목을 탭해야 합니다. iPhone에서는 추천 항목과 일치하지 않는 동네와 도시를 입력하면 이전 목적지가 그대로 남을 수 있습니다. 추천 항목을 탭하면 시트가 When 단계로 넘어갑니다.
3. When: 달력에서 체크인 날짜와 체크아웃 날짜를 차례로 고른 뒤 Next를 탭합니다. Dates, Months, Flexible은 별도 탭이며, 정확한 날짜가 주어졌을 때는 Dates를 사용합니다. iPhone 달력에는 월 이동 화살표가 없으므로 달력 내부를 위로 드래그해 이후 달로 이동합니다.
4. Who: 각 행의 플러스와 마이너스 버튼으로 Adults, Children, Infants, Pets 인원을 설정합니다. 탭한 뒤 각 숫자를 다시 읽어 확인합니다. iPhone에서는 각 인원 행이 내부에 버튼이 그려진 Slider 노드입니다. 탭이나 `phone_type`로 숫자가 바뀌지 않으면 플러스 버튼을 1포인트 드래그한 뒤 숫자를 다시 읽습니다.
5. Search를 탭합니다.
- 결과를 읽기 전에 결과 화면 상단의 요약(장소, 날짜, 인원)이 요청과 일치하는지 확인합니다.

## 지도와 목록
- 결과는 지도 위 목록 시트로 표시됩니다. 목록 시트를 위로 끌어 더 많은 숙소를 보거나, 하단의 Map 또는 List를 탭해 보기를 전환합니다.
- iPhone에서는 목록이 접힌 지도 화면으로 열립니다. List를 탭해 펼칩니다. 스크롤로 목록이 움직이지 않으면 목록 시트 안쪽을 드래그해 카드를 더 불러옵니다.
- 지도를 움직이면 현재 화면 영역으로 새로 검색됩니다. 다른 지역 검색을 요청받지 않았다면 지도를 건드리지 않습니다.
- iPhone에서 결과 시트나 열린 숙소 페이지의 맨 위를 넘어 아래로 드래그하면 지도로 접히고, 추가 드래그가 지도를 다른 지역으로 옮깁니다. 맨 위로 돌아가기 위해 확인 없이 연속으로 여러 번 위로 스와이프하지 않습니다. 한 번씩 스와이프하며 화면을 확인하거나 `phone_crawl`로 목록에서 숙소를 수집하고, 시트가 접히면 List를 탭해 다시 엽니다.

## 필터와 가격 범위
- 검색 요약 옆의 Filters(슬라이더 버튼)를 탭합니다. 시트에는 Type of place, Price range, Rooms and beds, Amenities 등의 항목이 있으며 아래로 스크롤해 이동합니다.
- Price range에는 막대 그래프 위의 양쪽 핸들 슬라이더와 그 아래 Minimum, Maximum 입력 칸이 있습니다.
- Minimum과 Maximum 칸이 텍스트 입력을 받으면 `phone_type`로 가격을 입력합니다. 그렇지 않으면 슬라이더에 `phone_type`로 "50 to 200" 같은 범위 값을 설정합니다.
- 어느 방법을 쓰든 두 입력 칸을 다시 읽어 요청한 숫자와 맞는지 확인한 뒤 적용합니다.
- iPhone의 Price range에는 양쪽 핸들 슬라이더 위에 Total과 Nightly 탭이, 아래에 Minimum과 Maximum 숫자 입력 칸이 있습니다. 먼저 해당 입력 칸에 `phone_type`로 입력합니다. 입력 칸과 슬라이더 모두에서 `phone_type`이 실패할 때만 슬라이더 핸들을 조금씩 드래그합니다. 적용한 뒤 결과 상단의 가격 칩을 다시 읽어 확인합니다.
- 가격이 1박 요금인지 총액인지 확인합니다. "Display total price" 스위치와 시트 라벨에 기준이 표시되므로 요청에 맞는 기준을 사용합니다.
- 하단의 "Show N places"를 탭해 적용합니다. "Clear all"은 모든 필터를 초기화합니다.

## 숙소 정보 읽기
- 결과 카드에는 사진, 장소와 유형, 평점과 리뷰 수, 날짜, 가격이 표시됩니다. 총액과 1박 가격이 함께 나올 수 있으므로 요청한 기준을 보고합니다.
- iPhone에서는 1박 가격으로 필터링해도 카드에 숙박 총액이 표시되고 날짜가 생략됩니다. 날짜는 상단의 검색 요약에서 읽습니다.
- 카드를 탭해 숙소 상세를 열면 제목, 평점, 호스트, 침대 및 욕실 수, 편의시설("Show all amenities"), 취소 정책, 가격과 하단의 Reserve 버튼이 보입니다.
- 카드의 하트를 탭하면 위시리스트에 저장되므로 요청받지 않았다면 탭하지 않습니다.

## 명시적 요청 없이 예약 금지
- 지정된 날짜의 숙소 예약을 명시적으로 요청받은 경우에만 Reserve 또는 Request to book을 탭해 결제 확인까지 진행합니다.
- 그 외에는 절대 Reserve, Request to book, 결제 버튼을 탭하거나 예약을 시작하지 않습니다.
- 요청하지 않은 예약 화면이 나타나면 실행을 멈추고 사용자에게 확인합니다.

## 팝업 및 중단 처리
- 실행 시 Accept all, Only necessary, Manage preferences가 있는 쿠키 시트가 열릴 수 있습니다. Only necessary를 탭합니다. 텍스트 탭이 빗나가면 스크린샷에서 버튼 위치를 확인해 탭합니다.
- 로그인 또는 회원가입 프롬프트는 X로 닫습니다. 사용자 계정이 필요한 작업이라면 멈추고 물어봅니다. 요청에서 명시적으로 로그인이나 계정 생성을 지시하고 정보를 제공한 경우에만 아래 가이드를 따릅니다.
- 알림이나 위치 권한 요청은 작업에 기기 위치가 필요하지 않다면 Don't allow 또는 Not now를 탭합니다.

## 참고 가이드
- [references/sign-in-and-signup.ko.md](references/sign-in-and-signup.ko.md): 요청에 따라 iPhone에서 로그인하거나 계정을 생성할 때 이메일 코드 입력 칸, 생년월일 휠, 두 개의 동의 화면, 본인 확인 절차를 다루는 안내입니다.
