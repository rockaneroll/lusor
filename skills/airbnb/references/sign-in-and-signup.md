# Airbnb sign-in and sign-up on iPhone

Checked on iPhone with iOS 27.0.1 and Airbnb 26.48. Match controls by label, not position.

Follow this guide only when the task asks you to sign in or create an Airbnb account and gives the details it needs: the email or phone number, the name, the birthdate and the password. Otherwise close the login prompt or stop and ask the person. Never invent a name, email, phone number, birthdate or password.

## The login screen

The login screen has one "Phone number or email" field with Continue, plus Google and Apple buttons. There is no separate "Continue with email" button. Type the email into the combined field and tap Continue.

## The email code

- The 6-digit code field shows as static text, "Verification code, six digits". `phone_type` with a text selector does not reach it. Fill it with a selector on its description (`desc`) instead.
- Continue appears only after the field has content.
- Use the code the person gives you.

## The create account form

- The fields come in this order: First name, Last name, "Select a date" for the birthdate, and Password.
- The password strength label can read "Error, Password strength: strong" while the password is valid. Strong means it passed.

## The birthdate wheels

- "Select a date" opens an iOS wheel picker. It shows as three Slider nodes: Month, Day and Year.
- Setting a value directly does not work, and a tap on a wheel does nothing. Drag each wheel up or down.
- A drag often closes the picker. Tap "Select a date" again and wait a moment before the next drag.
- Dragging Year can move Month by one. Read the full date again after every Year change.
- Enter only the birthdate the task gives.

## The consent screens

Two separate consent screens follow the form:
1. Terms, with "Agree and continue".
2. "Everyone belongs here", the Community Commitment, with "Agree and continue" and Decline.

Tap "Agree and continue" on each only when the task asks you to create the account.

## The identity check

After the Community Commitment, email sign-up on iPhone can open "Let us know it's really you". Its "Verify email and phone" button leads to a second email code and then to "Confirm your phone number". There is no Skip, Back does nothing, and the only other button is Log out.

If the task gives no phone number to verify, stop and tell the person. For a task that only searches stays, tap Log out and continue signed out.
