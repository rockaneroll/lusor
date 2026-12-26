---
name: bookmyshow
description: Find films in the BookMyShow Android app and read ratings, languages, formats, cinemas, showtimes and seat availability for a city and date. Use for looking up what is playing and when in India, without booking.
keywords: [bookmyshow, movies, films, cinema, showtimes, tickets, india, pvr, inox, cinepolis]
platform: android
app_package: com.bt.bms
author: Krishduttm
---

# BookMyShow: find films and showtimes

Tested by hand on an Android 14 emulator, in Bengaluru, signed out as "Guest".

## Before searching
- The city is under the "Welcome Guest!" title, such as "Bengaluru ›". Check it first, since showtimes depend on it.
- "Enable location to discover nearby events" is optional. Leave it alone.
- Home cards show the rating, the vote count and a "PROMOTED" badge only in the picture. The tree has just the film's name, so read ratings on the film's page.

## Search
- Two results can have the same name. "King" is listed once as "In cinemas now | Hindi, Tamil & 1 more" and once as "In Streaming | Tamil". Pick by the line under the name.
- A dubbed version can be its own result, such as "King (Bengali)".
- A markdown read can leave out the name of a result that matches the search words. Use the elements instead.
- The bottom bar covers the lower results. Scroll before tapping a result behind it.

## Film page
- Rating, votes, length, genre, age rating, release date, formats and languages are in the tree. "+1" after the languages means one more is hidden.
- "Book tickets" does not book anything by itself. It opens "Select language and format", with buttons such as "2D" under each language. The same label can appear under two languages, so tap the one below the right heading.
- That sheet decides what plays in this city. King's page listed Tamil, but the sheet offered only Hindi and Telugu.
- If the person named no language or format, ask, or pick one and say which.

## Showtimes
- The line under the dates, such as "Hindi • 2D", limits the list. "Change" switches it.
- The tree does not mark the chosen date. After a date is tapped it moves to the left end of the row and turns red. Confirm it in a screenshot.
- Each cinema is a name, then "Cancellation available" or "Non-cancellable", then its times.
- **Availability is shown only by color: green is available, yellow is filling fast, gray is sold out.** The tree has the same text for all three and calls a sold out time enabled and clickable. Take a screenshot before saying a show can be booked. If you cannot see one, say that availability was not checked.
- A label such as "GOLD", "ATMOS" or "INSIGNIA" belongs to the time right above it. Match them by position, because markdown reads list them out of order.
- "ENG" in a small box beside a time is the subtitle language.
- "₹0 - ₹100" is a price filter, not a ticket price. The list shows no ticket prices.
- A banner at the bottom covers part of the list. After scrolling, labels at the top can belong to a cinema that is out of view, so scroll back a little to see its name.

## Stop and ask first
- Stop at the showtimes list. Do not tap a time, choose seats or pay unless the person asked for it.
- If the app asks for a sign in, a phone number or a code, hand it to the person.

## Before reporting
Give the film, city, date, language and format, then each cinema with its times and labels. Mark each time as available, filling fast or sold out, or say that the color was not checked.
