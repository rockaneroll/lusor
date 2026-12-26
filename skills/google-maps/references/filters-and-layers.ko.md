# Google Maps 필터 및 레이어

iPhone의 Google Maps 26.49.0에서 확인한 안내입니다. Android에서는 라벨이 다를 수 있습니다. 위치가 아니라 라벨로 컨트롤을 선택합니다.

## 레이어 (Layers)

레이어 버튼은 지도 위에 있으며 iPhone에서의 라벨은 "Traffic & more"입니다.

레이어 시트는 두 그룹으로 나뉩니다.
- Map type: Default, Satellite, Terrain 중 정확히 하나만 선택됩니다.
- Map details: Transit, Traffic, Biking, Street View, Air Quality, Wildfires, Raised buildings는 각각 독립적으로 켜거나 끌 수 있습니다.

시트를 닫으려면 Dismiss를 탭합니다. 작업에서 요청한 경우에만 레이어를 변경하고, 보고하기 전에 선택된 상태를 다시 읽어 확인합니다.

## Explore 칩

Explore의 "Search here" 검색창 아래에 Ask Maps, Restaurants, Hotels, Coffee 칩이 있습니다. 행을 옆으로 스크롤하면 더 많은 칩이 나타납니다.

Ask Maps는 채팅 도우미를 엽니다. 요청받지 않았다면 건너뜁니다. 나머지 칩은 지도 중심 근처에서 해당 카테고리를 검색합니다.

## 카테고리 검색 결과

카테고리 검색은 지도 위에 장소 목록을 띄웁니다. 목록 위에 Filters, Open now, Cuisine, Price, Top rated 필터 칩 행이 놓입니다.

첫 번째 카드는 광고일 수 있으며 "Sponsored", 광고주 이름("By ..."), "About this ad" 링크가 표시됩니다. 종류를 가리지 않고 첫 결과를 요청한 경우가 아니라면 Sponsored 카드는 건너뜁니다.

## Filters 시트

Filters 칩을 탭하면 전체 시트가 열리며 다음 섹션이 포함됩니다.
- Price per person: $1부터 "$100 or more"까지 조절하는 양쪽 핸들 슬라이더입니다. 각 핸들 값을 담아 `phone_type`에 범위 값으로 설정합니다.
- Rating: Any, 3.5 stars, 4.0 stars, 4.5 stars
- Number of reviews: Any, "more than 1000"
- Hours: Any, Open now, Custom
- Cuisine: 음식 종류 목록이며 시트를 스크롤해 이동합니다.

시트에는 세 개의 버튼이 있습니다. Apply는 선택한 필터로 검색을 실행하고, Clear는 모든 섹션을 초기화하며, Close는 적용하지 않고 닫습니다.

Apply를 탭한 뒤 결과를 읽기 전에 목록 위의 칩에 선택한 필터가 반영됐는지 확인합니다.
