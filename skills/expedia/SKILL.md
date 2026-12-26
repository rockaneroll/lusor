---
name: expedia
description: Search and compare stays in the Expedia app on Android and iPhone. Use when the task involves finding a hotel or home by destination, dates and travelers, sorting or filtering by price, rating or cancellation policy, or reading a listing's price and rating.
keywords: [expedia, hotel, stay, home, vacation rental, travelers, dates, sort, filter, price, guest rating, flights, cars, packages]
platform: [android, ios]
app_package: com.expedia.bookings
bundle_id: com.expedia.bookings
---

# Expedia

## Opening and moving around
- Open it with `phone_open({app: "com.expedia.bookings"})`. The id is the same on Android and iPhone.
- Searching works without signing in.
- The bottom bar holds Home, Search, Trips, Inbox and Account. Home has the categories Stays, Flights, Cars and Packages at the top. Pick them by label, not position.

## Searching stays
1. On Home, select Stays and tap the "Where to" field.
2. Type the city and tap the suggestion that names the place (city, state, country). Don't tap the "Search for" line: it writes that whole phrase into the field.
3. Set the dates and the travelers, then search.
- Check the results header (place and count, for example 300+ properties) before reading any result.

## Sort and filter
- Any, Hotels and Homes sit above a row of filter chips: AI filters, the All filters button (an icon with no text), Price, Popular and Property cancellation options. The row scrolls sideways, so swipe it to reach the last chip.
- There is no sort button on the results page. Open All filters: the "Sort & Filter" sheet has a "Sort by" dropdown, default Recommended for you, with Price: low to high, Price: high to low, Distance from downtown, Guest rating and Star rating.
- The Popular chip opens "Popular filters", not a sort menu.
- After applying, check the chip shows the filter count and the results changed.

## Reading a listing
- A card shows the photo, name, area, guest rating with the review count and the price. Check whether the price is per night or the total, and whether taxes are included, from the card's labels.
- Tap a card to open the property and its rooms.

## Do not book unless explicitly asked
- When the task asks you to book a stay for given dates, book it: tap Reserve or Book and complete the payment confirmation.
- Otherwise never tap Reserve, Book or a payment button, and never start a booking.
- A booking prompt the task did not ask for stops the run, and you ask the person.

## Interruptions
- A sign-in prompt: close it unless the task needs the person's account. If it does, stop and ask the person.
- A notification or location prompt: tap Don't allow or Not now unless the task needs the phone's location.
