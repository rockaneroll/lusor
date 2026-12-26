---
name: airbnb
description: Search and compare stays in the Airbnb app on Android and iPhone. Use when the task involves finding a place to stay by destination, dates and guests, filtering by price or amenities, reading a listing's price, rating or details, or switching between the map and the list.
keywords: [airbnb, stay, rental, vacation rental, listing, book, dates, guests, price range, filters, map, wishlist]
platform: [android, ios]
app_package: com.airbnb.android
bundle_id: com.airbnb.app
---

# Airbnb

## Opening and moving around
- Open it with `phone_open({app: "com.airbnb.android"})` on Android or `phone_open({app: "com.airbnb.app"})` on iPhone.
- The bottom bar holds Explore, Wishlists, Trips, Messages and Profile, or Log in when no one is signed in. Pick tabs by label, not position.
- Explore opens on the search bar ("Where to?" or "Start your search") with category icons under it.

## Searching
1. Tap the search bar. The search sheet has three steps: Where, When and Who.
2. Where: type the destination and tap the matching suggestion. Always tap a suggestion. On iPhone, a neighborhood and city that match no suggestion can leave the previous destination active. The sheet moves on to When once you tap a suggestion.
3. When: pick the check-in date and then the check-out date in the calendar, then tap Next. Dates, Months and Flexible are separate tabs. Use Dates when the task gives exact dates. The iPhone calendar has no month arrows: drag up inside the calendar to reach later months.
4. Who: set Adults, Children, Infants and Pets with each row's plus and minus buttons. Read each count back after tapping. On iPhone each guest row is a Slider node with its buttons drawn inside. If a tap or `phone_type` does not change the count, drag the plus button by one point and read the count back.
5. Tap Search.
- Check the summary at the top of the results (place, dates, guests) before reading any result. It must match the task.

## Map and list
- Results show as a list over a map. Drag the list sheet up for more listings, or tap Map or List at the bottom to switch views.
- On iPhone, results open on the map with the list collapsed. Tap List to expand it. If a scroll does not move the list, drag inside the list sheet to load more cards.
- Moving the map runs a new search for the area on screen. Leave the map alone unless the task asks to search a different area.
- On iPhone, dragging down past the top of the results sheet or an open listing collapses it back onto the map, and extra drags move the map to a new area. Never run a blind multi-swipe scroll-up loop to return to the top. Scroll up one swipe at a time and check the screen after each, or use `phone_crawl` to collect listings from the list, and tap List to reopen the sheet if it collapses.

## Filters and price range
- Tap Filters (the sliders button) beside the search summary. The sheet has Type of place, Price range, Rooms and beds, Amenities and more below. Scroll the sheet to reach a section.
- Price range has a two-handle slider over a bar chart, with Minimum and Maximum fields under it.
- Set the price by typing into the Minimum and Maximum fields with `phone_type` when they accept text. Otherwise set the slider with `phone_type` and a range value such as "50 to 200".
- After either method, read both fields back. They must show the task's numbers before you apply.
- On iPhone, Price range has Total and Nightly tabs over the two-handle slider, with Minimum and Maximum number input fields underneath. Type into those fields with `phone_type` first. Only drag a slider handle in small steps if `phone_type` fails on both the fields and the slider. After you apply, read the price chip above the results back.
- Check whether the prices are per night or the total for the stay. The "Display total price" switch and the sheet's labels say which. Use the one the task asks for.
- Tap "Show N places" at the bottom to apply. "Clear all" resets every filter.

## Reading a listing
- A result card shows the photos, the place and type, the rating with the review count, the dates and the price. Total and per night prices may both appear. Report the one the task asks for.
- On iPhone, cards show the total price for the stay even when you filter by nightly price, and they leave out the dates. Read the dates from the search summary at the top.
- Tap a card to open the listing: the title, rating, host, beds and baths, amenities ("Show all amenities"), the cancellation policy and the price with Reserve at the bottom.
- Tapping the heart on a card saves it to a wishlist. Don't tap it unless the task asks.

## Do not book unless explicitly asked
- When the task asks you to book a listing for given dates, book it: tap Reserve or Request to book and complete the payment confirmation.
- Otherwise never tap Reserve, Request to book or a payment button, and never start a booking.
- A booking prompt the task did not ask for stops the run, and you ask the person.

## Interruptions
- A cookie sheet with Accept all, Only necessary and Manage preferences can open at launch. Tap Only necessary. If a tap on its text misses, tap the button where the screenshot shows it.
- Log in or sign up prompts: close them with the X. If the task needs the person's account, stop and ask. Sign in or create an account only when the task asks for it and gives the details. Then follow the guide below.
- A notification or location prompt: tap Don't allow or Not now unless the task needs the phone's location.

## Reference guides
- [references/sign-in-and-signup.md](references/sign-in-and-signup.md): signing in or creating an account on iPhone when the task asks for it, including the email code field, the birthdate wheels, the two consent screens and the identity check.
