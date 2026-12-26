---
name: lyft
description: Open the Lyft app on Android and iPhone and handle its sign-in wall. Use when the task involves Lyft rides, ride prices or pickup times, so the agent knows the app needs the person's account before it shows a map.
keywords: [lyft, ride, rideshare, taxi, pickup, destination, ride price, sign in]
platform: [android, ios]
app_package: me.lyft.android
bundle_id: com.zimride.instant
---

# Lyft

## Opening
- Open it with `phone_open({app: "me.lyft.android"})` on Android or `phone_open({app: "com.zimride.instant"})` on iPhone.
- A welcome screen reads "Let's get you there" with a Get started button. Get started leads to "Welcome to Lyft", a phone number screen for signing up or logging in.

## The sign-in wall
- Signed out, Lyft shows no map, ride options or prices, and there is no guest option.
- Never type a phone number, and never pick an account, unless the task gives the number and asks you to sign in. Otherwise stop and ask the person to sign in on the phone.
- The text message code that follows is the person's to enter. Stop and ask them.

## When the person is signed in
- Lyft asks for the destination and uses the phone's location for pickup. Check the pickup and destination shown match the task before reading any price or time.
- Ride options list a price and a pickup or arrival time each. Report them with the option name, as the screen shows them.

## Do not request a ride unless explicitly asked
- When the task asks you to request a ride, request it: tap the request button and complete any payment confirmation.
- Otherwise never tap the request button. It books a ride and charges the person.
- A ride prompt the task did not ask for stops the run, and you ask the person.
- Don't change the saved payment method.

## Interruptions
- A location prompt: Lyft needs it for pickup. Allow it only when the task needs a ride quote or a ride. Otherwise tap Don't allow.
- A notification prompt or a membership offer: tap Don't allow or close it. Never start a trial or a subscription.
