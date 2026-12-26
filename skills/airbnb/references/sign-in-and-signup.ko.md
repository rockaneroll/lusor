# iPhone Airbnb 로그인 및 회원가입

iOS 27.0.1 및 Airbnb 26.48 환경의 iPhone에서 확인한 안내입니다. 위치가 아니라 라벨로 컨트롤을 선택합니다.

작업에서 Airbnb 로그인이나 계정 생성을 명시적으로 요청하고 필요한 정보(이메일 또는 전화번호, 이름, 생년월일, 비밀번호)를 모두 제공한 경우에만 이 가이드를 따릅니다. 그렇지 않으면 로그인 프롬프트를 닫거나 멈추고 사용자에게 확인합니다. 이름, 이메일, 전화번호, 생년월일, 비밀번호를 절대 임의로 만들어 입력하지 않습니다.

## 로그인 화면

로그인 화면에는 "Phone number or email" 통합 입력 칸 하나와 Continue 버튼, 그리고 Google 및 Apple 버튼이 있습니다. 별도의 "Continue with email" 버튼은 없습니다. 통합 입력 칸에 이메일을 입력하고 Continue를 탭합니다.

## 이메일 인증 코드

- 6자리 코드 입력 칸은 정적 텍스트인 "Verification code, six digits"로 표시됩니다. 텍스트 선택자로 `phone_type`을 호출하면 입력되지 않으므로 대신 설명(`desc`) 선택자로 입력합니다.
- 입력 칸에 값이 들어가야 Continue 버튼이 나타납니다.
- 사용자가 제공한 코드만 사용합니다.

## 계정 생성 양식

- 입력 칸은 First name, Last name, 생년월일용 "Select a date", Password 순서로 배치됩니다.
- 비밀번호가 유효한데도 비밀번호 강도 라벨이 "Error, Password strength: strong"으로 표시될 수 있습니다. strong이면 조건을 통과한 상태입니다.

## 생년월일 휠

- "Select a date"를 누르면 iOS 휠 선택기가 열립니다. Month, Day, Year 세 개의 Slider 노드로 표시됩니다.
- 값을 직접 지정하는 방식은 작동하지 않으며 휠을 탭해도 반응이 없습니다. 각 휠을 위아래로 드래그해야 합니다.
- 한 번 드래그하면 선택기가 닫히는 경우가 많습니다. "Select a date"를 다시 탭하고 잠시 기다린 뒤 다음 드래그를 진행합니다.
- Year를 드래그하면 Month가 한 칸 움직일 수 있습니다. Year를 바꿀 때마다 전체 날짜를 다시 읽어 확인합니다.
- 작업에서 제공한 생년월일만 입력합니다.

## 동의 화면

양식 작성 뒤 두 개의 별도 동의 화면이 이어집니다.
1. 약관 화면: "Agree and continue" 버튼
2. "Everyone belongs here"(커뮤니티 서약): "Agree and continue"와 Decline 버튼

작업에서 계정 생성을 명시적으로 요청한 경우에만 각 화면의 "Agree and continue"를 탭합니다.

## 본인 확인 절차

커뮤니티 서약 이후 iPhone 이메일 가입에서는 "Let us know it's really you" 화면이 열릴 수 있습니다. "Verify email and phone" 버튼을 누르면 두 번째 이메일 코드 입력에 이어 "Confirm your phone number"로 넘어갑니다. Skip 버튼이 없고 Back도 동작하지 않으며 다른 버튼은 Log out뿐입니다.

작업에 인증할 전화번호가 주어지지 않았다면 멈추고 사용자에게 알립니다. 숙소 검색만 필요한 작업이라면 Log out을 탭하고 로그아웃 상태로 계속 진행합니다.
