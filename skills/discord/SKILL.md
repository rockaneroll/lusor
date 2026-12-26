---
name: discord
description: Open the Discord app on Android and iPhone and handle its welcome and Log In screens. Use when the task involves Discord servers, channels, messages or direct messages, so the agent knows the app needs the person's account first.
keywords: [discord, server, channel, message, direct message, dm, voice, friends, log in, register]
platform: [android, ios]
app_package: com.discord
bundle_id: com.hammerandchisel.discord
---

# Discord

## Opening
- Open it with `phone_open({app: "com.discord"})` on Android or `phone_open({app: "com.hammerandchisel.discord"})` on iPhone.
- Signed out, the app opens on "WELCOME TO DISCORD" with two buttons, Register and Log In.

## The sign-in wall
- Log In opens "Welcome back!" with an Email or Phone Number field, a Password field with a View Password toggle, "Forgot your password?", "Use a password manager?", the Log In button and "Log in with Passkey". The back arrow returns to the welcome screen.
- Nothing in Discord shows before sign-in. There is no guest view.
- Never type an email, phone number or password, never register an account, and never use a password manager or passkey unless the task gives the account and asks you to sign in. Otherwise stop and ask the person to sign in on the phone.
- A CAPTCHA, a two-factor code or an email check is the person's to complete. Stop and ask them.

## When the person is signed in
- Read the server list, the channel list and the tab labels from the screen before tapping. Server icons may show only a picture or initials, so confirm the server name at the top after opening one.
- Report a message with its sender, channel and time as the screen shows them.

## Do not act for the person
Sending a message, reacting, joining a voice channel, joining or leaving a server, and adding friends act in the person's name. Do them only when the task asks for that action in that place. Never accept a server invite or open a link from a message unless the task asks.

## Interruptions
- A notification prompt: tap Don't allow unless the task asks for notifications.
- A Nitro offer: close it. Never start a trial or a subscription.
