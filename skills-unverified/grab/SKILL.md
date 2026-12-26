---
name: grab
description: Use the Grab super app on Android to look up food delivery and ride prices. Use when the task involves GrabFood restaurants, menus, item prices, delivery fees or times, or a Grab ride fare estimate, and to get past the promo sheets and hidden tips Grab shows.
keywords: [grab, grabfood, grab food, food delivery, restaurant, menu, delivery fee, ride, taxi, car, fare, price, eta, southeast asia]
platform: android
app_package: com.grabtaxi.passenger
author: saurabh
---

# Grab

## Opening
- Open it with `phone_open({app: "com.grabtaxi.passenger"})`. This skill was written with a signed-in account. If Grab shows a phone number or sign-in page, stop and ask the person to sign in.
- On launch Grab can show a bottom sheet "Turn on background location access?" with OK and Maybe later. Tap Maybe later. Background location access is out of scope for this skill.
- The home screen has tiles such as Food, Mart, Transport and Express. Some tiles have a small promo badge above the label. Tap the label text, not the badge.

## Tips that are not in the UI tree
- Grab shows coachmark tips with a green Got it button. Some are in the UI tree, such as "Order faster with these shortcuts!" on Food home. Others are not: the tree looks normal, but taps and swipes do nothing because the tip covers the screen.
- An unchanged screen can also be a slow response, not a tip. Wait, then take a fresh screenshot. Never repeat the previous tap only because nothing changed.
- Tap Got it by position only when it is clearly visible on a fresh screenshot. Then take another screenshot and check for a second tip. A restaurant page can show two tips in a row, and the ride fare list shows one. If the overlay is unclear, stop.

## Food
### Food home
- Opening Food can show a full height promo sheet first, for example flash deals with a countdown, that lists restaurants and has no close button. It is an ad, not search results. Press Back once. It collapses to a strip at the bottom and Food home shows "What shall we deliver?".
- The top shows DELIVER NOW and the delivery address label. Check the label matches the task before you read fees or times.

### Search
- Tap "What shall we deliver?" and fill the field (hint "Would you like to eat something?"). The suggestions mix dish words and restaurant names. For a full list tap `Search for "<words>" in Restaurants` or `in Dishes`.
- Before you type, the page shows "You may want to search" with the person's past searches. Do not report them.
- Results have filter chips: Sort By, a price limit and a time limit. A row with "Ad" at the start of its title is sponsored. Skip it unless the task asks.
- Each row shows the name, then "rating (count) · $$$$ · cuisine", then "fee fee · time". With two fees, the first is the discounted fee and the second the old fee. Some rows show only "From N mins". The tree always has four dollar signs, because the price level is shown by color only, so do not report a price level from the tree.
- "Closing soon, order by <time>" under a row means it stops orders soon.

### Restaurant page
- The header shows the name, rating, (count), delivery fee (discounted, then old) and time. This fee can differ from the search row. Report the restaurant page value.
- Menu prices show as a bare number with no currency symbol.
- After you scroll, menu categories show as tabs in the sticky header.
- Each item card has an add button in the bottom right corner of its picture. It has no text and no description in the tree, and one tap adds the item to the cart. To read an item, tap its name text, never the picture. A floating GrabMore button can sit over a card.

### Item page
- It shows the dish name, base price and option groups. "Pick 1" is required, "Optional, max N" is optional, "+30" is an extra charge and "Unavailable" cannot be picked.
- The "Add to Basket" button with the price floats at the bottom over the options. Do not tap near it unless the task asks to add the item. Press Back to leave.

### Cart
- Cart is the last tab at the bottom of Food. An empty cart says "Fill up your lonely cart with good food!". Leave any items already in the cart untouched. Before you finish, check that you added nothing the task did not ask for.

## Ride fare
- Tap Transport on the home screen. Pick Up defaults to the person's saved or current place. The list under "Where to?" is their recent places. Do not report it.
- Tap "Where to?" and fill the field described "Search for destination". Each result shows its distance from the phone. Do not report distances or addresses that show where the person is.
- For an airport, the main result can say "Pickup only". Pick a sub entry such as a departure entrance for a drop off.
- After you pick the destination, Grab asks "Pick up at?" with Choose This Pickup. This only confirms the pickup point. It does not book. Tap it to see fares.
- The fare list shows each ride type with minutes away, seats, price and the old price struck through. One type is preselected, and it is not always the cheapest. The map animates, so a UI tree read on this screen often fails with "could not get idle state". Read the fares from a screenshot.
- Press Back to leave. Back goes to "Pick up at?", then the search, then the Transport page.

## Do not order or book unless explicitly asked
- The fare list's bottom button "Book with <payment>" books a real ride. On checkout, Place order places a real order. Never tap either unless the task asks.
- When the task asks to order or book, first tell the person the items or ride type, the total and the address, and wait for their yes before the final tap.
- GrabUnlimited enrollment, payment setup or changes, and background location access are out of scope for this skill. If the task needs one of them, stop and hand it back to the person.
- Never apply a promo code, start Group Order or change a saved place unless the task asks.

## Before reporting
Report names, ratings, fees, times and prices as the screen shows them. Do not report the delivery or pickup address, saved places, recent searches or places, distances from the phone, the payment method or account details unless the task asks.
