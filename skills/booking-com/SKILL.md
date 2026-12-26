---
name: booking-com
description: Search and compare stays in the Booking.com app on Android and iPhone. Use when the task involves finding a hotel or apartment by destination, dates and guests, sorting or filtering results by price, rating or budget, or reading a property's score, reviews, price and taxes.
keywords: [booking, booking.com, hotel, stay, property, rooms, dates, guests, sort, filter, budget, review score, price, taxes]
platform: [android, ios]
app_package: com.booking
bundle_id: com.booking.BookingApp
---

# Booking.com

## Opening and moving around
- Open it with `phone_open({app: "com.booking"})` on Android or `phone_open({app: "com.booking.BookingApp"})` on iPhone.
- On first launch, "Please turn on notifications" comes up: tap "Not now". A sign-in sheet follows: close it with the X to browse as a guest.
- The top tabs are Stays, Flights and Car rental. The bottom bar holds Search, Saved, Bookings and Sign in. Pick tabs by label, not position.

## Searching
1. On Search with Stays selected, tap the destination field and pick the matching suggestion.
2. Tap the dates line ("Staying from ... until ...") and set check-in and check-out.
3. Tap the rooms line ("1 room, 2 adults, 0 children") and set the counts. Read them back.
4. Tap Search.
- Check the results header (place and dates) and the property count before reading any result.

## Sort, filter and map
- Sort opens "Sort by": Our top picks, Price (low to high), Property rating (high to low), Guest Review Score, Distance From Downtown and others. Pick one and tap Apply.
- Filter opens "Set your filters": a "Your budget" slider, Popular Filters with counts, and more sections below. The footer shows the matching count. Tap Show results to apply, or Reset.
- Quick chips under the header (Hotels, Breakfast included, Very Good: 8+) apply one filter each.
- Map shows the results on a map. The map may load blank. Use the list to read prices and names.

## Reading a property
- A card shows the name, the review score badge with its word and review count (for example 6.6, Pleasant, 138 reviews), the distance from downtown, the room type, and the price for the stated nights and guests.
- A struck-through "Original price" beside a "Current price" means a discount. Taxes are listed separately (for example "+18 USD taxes and charges"). Report the price the task asks for and say whether taxes are included.
- Promo cards (identity checks, credit cards) sit between properties. Skip them.
- Tap a card to open the property: title, score, address, photos, Property highlights, check-in and check-out, and "See your options" for the rooms.

## Do not book unless explicitly asked
- When the task asks you to book a room for given dates, book it: tap Select and Reserve and complete the payment confirmation.
- Otherwise never tap Select, Reserve or a payment button, and never start a booking.
- A booking prompt the task did not ask for stops the run, and you ask the person.

## Interruptions
- Sign-in prompts: close them with the X. If the task needs the person's account, stop and ask.
- A dismissible banner about how payments affect listing order can be closed.
