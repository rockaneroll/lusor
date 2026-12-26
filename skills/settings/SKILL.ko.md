---
name: settings
description: Android와 iPhone의 기기 기본 설정(Settings) 앱을 탐색합니다. Wi-Fi, Bluetooth, 알림, 배터리, 저장 공간, 디스플레이, 소리, 접근성, 앱 권한 확인 및 변경, 기기 모델·OS 버전·소프트웨어 업데이트 상태 조회에 사용합니다.
keywords: [settings, preferences, wifi, wi-fi, bluetooth, notifications, battery, storage, display, brightness, sound, accessibility, permissions, about phone, software update, os version, 설정, 와이파이, 블루투스, 알림, 배터리, 저장공간, 권한]
platform: [android, ios]
app_package: com.android.settings
bundle_id: com.apple.Preferences
---

# 설정 (Settings)

## 두 플랫폼 공통
- 알려진 페이지를 변경 없이 읽을 때는 `phone_scrape`, 특정 페이지로 이동할 때는 `phone_goto`를 사용합니다. 두 도구 모두 화면에 적힌 행 이름을 사용하므로 경로는 플랫폼에 따라 다릅니다. 예를 들어 iPhone에서는 `phone_scrape({url: "app://settings/general/about"})`, Android에서는 `phone_goto({route: ["About phone"]})`를 사용합니다.
- 행 이름은 제조사와 OS 버전에 따라 다릅니다. 원하는 행이 화면에 보이지 않으면 없다고 단정하기 전에 목록 전체를 스크롤하거나 설정 검색을 사용합니다.
- "X가 켜져 있는가"에 대한 답은 스위치 상태에서 확인합니다. 행의 부제목이 아니라 스위치를 직접 읽고, 토글한 뒤에도 상태를 다시 확인합니다.
- 작업에서 지정한 설정만 변경합니다. 그 외 모든 스위치, 슬라이더, 선택기는 그대로 둡니다.

## Android
- 순정 Android 또는 Pixel 기기의 기본 목록 순서(위에서 아래): Network & internet, Connected devices, Apps, Notifications, Battery, Storage, Sound & vibration, Display, Accessibility, Security & privacy, System, About phone. Samsung 기기는 Wi-Fi와 Bluetooth를 Connections 아래에, About phone을 맨 아래 부근에 둡니다.
- 기본 목록 상단에 검색창("Search settings")이 있습니다. 설정 이름을 입력하고 일치하는 결과를 엽니다. 각 결과 제목 아래에 전체 경로가 표시됩니다.
- Wi-Fi: Network & internet > Internet. Bluetooth: Connected devices > Connection preferences > Bluetooth. Samsung에서는 둘 다 Connections 아래에 있습니다.
- 개별 앱의 권한, 알림, 저장 공간: Apps > See all apps에서 해당 앱을 선택합니다.
- Android 버전과 모델: About phone. 빌드 번호와 보안 패치 날짜는 Android version 아래에 있습니다.
- 소프트웨어 업데이트: System > Software updates(Samsung에서는 Software update).
- 일부 페이지는 확인 대화상자(Forget network, Reset, Clear storage)를 띄웁니다. 이는 변경 작업으로 취급하며, 작업에서 정확히 그 변경을 요청한 경우에만 확인합니다.

## iPhone
- 기본 목록은 그룹별로 구성됩니다(위에서 아래): Apple Account 카드; Wi-Fi, Bluetooth, Cellular, Battery; General, Accessibility, Camera, Display & Brightness 등 기기 페이지; Notifications, Sounds & Haptics, Focus, Screen Time; Face ID & Passcode, Privacy & Security; 이어서 Wallet & Apple Pay 같은 Apple 서비스.
- iOS 18 이상에서는 설치된 각 앱의 설정이 기본 목록 맨 아래 행인 Apps 안에 모여 있습니다. 이전 버전에서는 기본 목록 하단에 앱들이 직접 나열됩니다.
- 검색창은 기본 목록 맨 위에 있습니다. 숨겨져 있으면 목록 상단에서 아래로 끌어 내려 표시합니다.
- General > About에서 모델, iOS 버전, 일련번호, 저장 공간 총량을, General > Software Update에서 업데이트 상태를, General > iPhone Storage에서 앱별 용량을 확인합니다.
- General > Transfer or Reset iPhone은 기기를 초기화하거나 데이터를 지웁니다. 작업에서 정확히 해당 작업을 요청하지 않았다면 절대 Reset이나 Erase All Content and Settings를 열지 않으며, 확인 전에는 반드시 멈추고 사용자에게 묻습니다.
- Battery에서는 배터리 잔량(%), Low Power Mode, Battery Health & Charging을 확인할 수 있습니다.
- Privacy & Security에는 각 권한(Location Services, Camera, Photos 등)이 나열되며, 항목을 열면 권한을 요청한 앱 목록이 표시됩니다.

## 암호 및 결제 화면
- Face ID & Passcode는 항상 기기 암호를 요구합니다. Wallet & Apple Pay와 Screen Time도 암호를 요구할 수 있습니다. 절대 암호를 입력하지 않습니다. 암호 입력 창이 떠 있는 동안에는 해당 창의 Cancel 또는 닫기 버튼 외에 아무것도 탭하지 말고, 해당 페이지에 사용자 암호가 필요함을 보고합니다.
- 결제 카드를 추가, 삭제, 변경하지 않습니다.

## 보고 전 확인
변경 사항이 반영된 뒤 작업에서 지정한 페이지에서 값을 다시 읽고, 기기 화면에 표시된 행 라벨과 함께 보고합니다.
