---
name: doordash
description: Open and browse the DoorDash food delivery app on Android and iPhone. Use when the task involves finding restaurants or stores, reading menus, prices, delivery fees or delivery times, or checking an order, and to handle the sign-in screen DoorDash shows when no one is signed in.
keywords: [doordash, door dash, food delivery, restaurant, menu, delivery fee, delivery time, order, takeout, grocery, dasher]
platform: [android, ios]
app_package: com.dd.doordash
bundle_id: doordash.DoorDashConsumer
---

# DoorDash

## Opening
- Open it with `phone_open({app: "com.dd.doordash"})` on Android or `phone_open({app: "doordash.DoorDashConsumer"})` on iPhone.

## Signed out
When no one is signed in, DoorDash opens straight on a sign-in screen. It shows:
- a phone number field with a +1 country code dropdown, "Use email instead" and a Continue button,
- Continue with Google, Continue with Facebook and Continue with Apple,
- a "Search Nearby" button at the bottom. There is no button labeled "Browse as guest".

## Search Nearby gotcha
"Search Nearby" is the only guest path, and it may not load.
- On Android it showed a blank white screen with a red loading spinner for about 20 seconds and no tabs, address bar or search box. Wait once for up to 20 seconds.
- On iPhone it opened a "Whoops" sheet: "The data couldn't be read because it isn't in the correct format." Tap OK.

If the home screen has not loaded, stop and tell the person that DoorDash needs them to sign in. Don't tap Search Nearby again and again.

Never type a phone number, email, code or password, and never pick a sign-in option yourself. If the task needs the person's account, stop and ask them to sign in.

## Signed in
- The home screen has the delivery address at the top, a search field, category chips and lists of stores. The bottom bar holds the main sections such as Home, Search and Orders. Pick tabs by label, not position.
- Check the delivery address at the top before reading prices or times. Don't change it unless the task asks, and don't report it.
- A store card shows the name, rating, delivery time and delivery fee. Open it for the menu, item prices and any fees or minimums.

## Do not order unless explicitly asked
- When the task asks you to order items, order them: add them to the cart, check out and complete the payment confirmation with Place order.
- Otherwise never tap Add to cart, Checkout or Place order.
- An order prompt the task did not ask for stops the run, and you ask the person.
- Never start a DashPass trial or subscription unless the task asks.

## Interruptions
- A location prompt: tap Don't allow unless the task needs the phone's location. If it does, ask the person first.
- A notification prompt: tap Don't allow.

## Reference guides
- [references/sign-in-and-guest-gates.md](references/sign-in-and-guest-gates.md): the signed-out screen and how Search Nearby fails on each platform.

## Before reporting
Report each value with the store it came from: rating, delivery time and fees as the screen shows them.
