---
name: instacart
description: Open the Instacart app on Android and iPhone and handle its sign-in wall. Use when the task involves Instacart stores, groceries, product prices or delivery orders, so the agent knows the app needs the person's account before it shows anything.
keywords: [instacart, groceries, grocery delivery, store, product, price, cart, order, sign in]
platform: [android, ios]
app_package: com.instacart.client
bundle_id: com.instacart.client
---

# Instacart

## Opening
- Open it with `phone_open({app: "com.instacart.client"})`. The id is the same on Android and iPhone.
- The app opens on a welcome screen with a personal or business account switch and the sign-up and log-in buttons.

## The sign-in wall
- Signed out, Instacart shows no stores, search or tabs, and there is no guest option. The retailer logos on the welcome screen are not buttons. Back from the welcome screen leaves the app.
- The log in and sign up screens have Email and Phone number tabs, Continue with Google and Continue with Facebook.
- Never type an email, phone number or password, and never pick an account, unless the task gives them and asks you to sign in. Otherwise stop and ask the person to sign in on the phone.
- A one-time code or other verification step is the person's to complete. Stop and ask them.

## When the person is signed in
- Read the store, the delivery address and the tab labels from the screen before tapping. Prices differ between stores, so report the store with each price.
- Check the delivery address matches the task before reading prices, fees or delivery times.

## Do not order unless explicitly asked
- When the task asks you to order items, order them: add them to the cart, check out and complete the payment confirmation with Place order.
- Otherwise never tap Add to cart, Checkout or Place order.
- An order prompt the task did not ask for stops the run, and you ask the person.
- Don't change the saved address or payment method.

## Interruptions
- A notification or location prompt: tap Don't allow or Not now unless the task needs the phone's location.
- A membership or promo offer: close it. Never start a trial or a subscription.
