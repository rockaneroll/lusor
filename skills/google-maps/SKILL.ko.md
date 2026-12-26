---
name: google-maps
description: Android와 iPhone용 Google Maps 앱에서 장소를 검색하고 상세 정보를 확인합니다. 장소·매장·주소 찾기, 평점·리뷰 수·카테고리·영업시간 읽기, Android에서 휠체어 접근성 확인, 주변 카테고리 탐색, 길찾기 조회에 사용합니다.
keywords: [google maps, maps, map, place, address, directions, rating, reviews, opening hours, nearby, restaurants, hotels, coffee, route, 구글 지도, 구글맵, 장소, 주소, 길찾기, 영업시간, 경로, accessibility, wheelchair access, 휠체어, 접근성]
platform: [android, ios]
app_package: com.google.android.apps.maps
bundle_id: com.google.Maps
---

# Google Maps

## 앱 실행 및 이동
- Android에서는 `phone_open({app: "com.google.android.apps.maps"})`, iPhone에서는 `phone_open({app: "com.google.Maps"})`로 앱을 엽니다.
- 하단 바에는 Explore, You, Contribute가 있습니다. 위치가 아니라 라벨로 탭을 선택합니다.
- Explore 상단에는 음성 검색과 Lens가 붙은 "Search here" 검색창과 계정 아바타(로그아웃 상태에서는 "Sign in")가 있습니다. 로그인하지 않아도 앱을 사용할 수 있습니다.
- 검색창 아래에는 Restaurants, Hotels, Coffee, Shopping 같은 카테고리 칩과 "See nearby attractions" 버튼이 있으며, 지도 위에는 Layers 버튼과 길찾기 버튼이 있습니다.
- 이전 세션의 장소 카드가 열린 채로 앱이 시작될 수 있으므로 새 검색 전에 해당 카드를 닫습니다.
- Clear search를 누르면 Explore로 돌아가지만 "Search here"에 포커스가 잡히지 않으므로 입력 전에 "Search here"를 다시 탭합니다.

## 검색
1. "Search here"를 탭하고 장소 이름을 입력한 뒤 Enter를 누릅니다.
2. 정확히 일치하는 곳이 하나뿐이면 결과 목록 없이 바로 장소 페이지가 열립니다. 더 넓은 검색어는 지도 위에 결과 목록을 띄우므로 작업과 일치하는 결과를 탭합니다.
3. 내용을 읽기 전에 장소 시트 상단 제목이 요청한 장소와 맞는지 확인합니다.
4. 카테고리 검색에서는 맨 앞에 Sponsored 카드가 나올 수 있습니다. 종류를 가리지 않고 첫 결과를 요청한 경우가 아니라면 건너뜁니다.

## 장소 정보 읽기
- 장소 시트에는 이름, 괄호 안 리뷰 수를 포함한 평점(예: 4.8 stars (304,429)), 카테고리, 현재 영업 상태와 다음 개점 또는 마감 시간이 표시됩니다.
- 그 아래의 작업 버튼에는 Directions, Call이 있고 장소에 따라 Tickets나 Directory가 포함됩니다. 나머지 버튼을 보려면 행을 옆으로 스크롤합니다.
- 버튼 아래에는 Overview, Reviews, Photos 탭이 있으며 일부 장소에는 Tickets 같은 추가 탭이 붙습니다. iPhone에서는 장소 시트가 절반 높이로 열리므로 탭을 보려면 시트를 위로 스와이프합니다.
- 영업 상태 줄을 탭하면 요일별 전체 영업시간이 펼쳐집니다. 화면에 표시된 그대로 영업시간을 보고합니다.

## 길찾기
- Directions를 탭해 이동 수단을 고르고 경로, 소요 시간, 거리를 읽습니다.
- 명시적으로 요청받지 않았다면 실시간 내비게이션을 시작하는 Start를 탭하지 않습니다.
- 요청한 이동 수단의 소요 시간, 거리, 경로 이름을 보고합니다.

## 위치 및 개인정보
- 지도 위의 위치 서비스 경고는 기기 위치가 꺼져 있다는 뜻입니다. 기기 위치가 필요한 작업이 아니면 켜지 않습니다. 위치가 필요하다면 먼저 사용자에게 묻습니다.
- 요청받지 않았다면 기기의 현재 위치, 집·직장 주소, You 탭 기록은 보고하지 않습니다.

## 팝업 및 중단 처리
- 로그인 프롬프트: 사용자 계정이 필요한 작업이 아니면 닫거나 "Not now"를 탭합니다. 계정이 필요하면 멈추고 사용자에게 확인합니다.
- 알림 또는 위치 권한 요청: 필요하지 않다면 Don't allow를 탭합니다.
- 요청받지 않았다면 Contribute에서 리뷰를 작성하거나 사진을 추가하거나 장소 정보를 수정하지 않습니다.

## 참고 가이드
- [Android 휠체어 접근성 확인](references/wheelchair-access.ko.md): 장소를 비교할 때 출입구, 주차장, 화장실의 휠체어 접근성을 확인하는 방법입니다.
- [references/filters-and-layers.ko.md](references/filters-and-layers.ko.md): Layers 시트, Explore 칩, 카테고리 필터 칩, 전체 Filters 시트 안내입니다.
- [references/directions-and-routes.ko.md](references/directions-and-routes.ko.md): 장소 시트, Directions 컨트롤, 이동 수단, 계산된 경로 화면 안내입니다.

## 보고 전 확인
화면에 표시된 그대로 장소 이름과 함께 읽은 값(평점, 리뷰 수, 카테고리, 영업 상태, 영업시간)을 보고합니다.
