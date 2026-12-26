---
name: google-contacts
description: Create a contact in Google Contacts for Android with a name, phone number and email, including the email label.
keywords: [contacts, contact, phone number, email, address book]
platform: android
app_package: com.google.android.contacts
author: S-Sahanii0
---

# Google Contacts: create a contact

## Steps

1. Open `com.google.android.contacts` with openApp, even if it is already on screen. Otherwise taps and typing can be refused.
2. If a contact's detail page is open, press Back to reach the list.
3. Tap `Create contact`.
4. Fill `First name` and `Last name`.
5. Scroll down and fill `Phone (Mobile)`. The label defaults to Mobile.
6. Tap `Add email` and fill the email.
7. The email `Label` defaults to `Home`. If the task asks for another type, tap the `Label` dropdown, choose it (for example `Work`), and check that it changed.
8. Tap `Save`.
9. On `Contact info`, check the name, the number and its label, and the email and its label. Do not report success if any of them differ from the task.

## If something fails

- **"Text did not land" and the field still shows its hint:** Gboard's `Try out your stylus` popup may be covering the form and taking the text. The agent may not see it in the accessibility tree. Stop retrying, ask the user to tap `Cancel`, then read the screen again.
- **Stale element ref:** take a new snapshot before the next action.
- **Selectors:** in tree-only mode use `ref`, `text`, `desc` or `res`. `describe` does not work.
- **Save is refused:** ask the user to tap `Save`. Do not say the contact was saved until `Contact info` shows it.

## Safety

- Do not edit, merge or delete existing contacts unless the user asks, and confirm first.
- After tapping `Save`, check the result before trying again, to avoid duplicates.
- Do not repeat other contacts' details.
