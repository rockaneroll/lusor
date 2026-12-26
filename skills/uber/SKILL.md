---
name: uber
description: Open the Uber ride app on Android and iPhone and check ride options, prices and trips. Use when the task involves looking up a ride price or arrival time, comparing ride types, or reading past trips, and to handle the sign-in screen Uber shows when no one is signed in.
keywords: [uber, ride, taxi, car, fare, price, eta, pickup, dropoff, trip, uberx, comfort]
platform: [android, ios]
app_package: com.ubercab
bundle_id: com.ubercab.UberClient
---

# Uber

## Opening
- Open it with `phone_open({app: "com.ubercab"})` on Android or `phone_open({app: "com.ubercab.UberClient"})` on iPhone.
- On launch Uber may ask for location ("Allow Uber to access this device's location?"). Tap Don't allow unless the task needs the phone's location. If it does, ask the person first.

## Signed out
When no one is signed in, Uber opens on a "Welcome to Uber" page titled "Sign up or Log in with Uber". There is no guest option. It shows:
- a country code picker and a phone number field with a passkey icon,
- a black Continue button, an "or" divider, Continue with Google and Continue with Email.
- The keyboard may open over the lower buttons. Close it to see them all.

If the task needs Uber and you see this page, stop and ask the person to sign in. Never type a phone number, email, code or password, and never pick a sign-in option yourself.

## Signed in
- The home screen has a "Where to?" search field and shortcuts for services such as Ride. The bottom bar holds Home, Services, Activity and Account. Pick tabs by label, not position.
- To check a price, tap "Where to?", enter the pickup and destination, and pick the matching suggestions. The ride list shows each ride type with its price and arrival time.
- Activity lists past and upcoming trips. Open a trip for its date, route and fare.

## Do not request a ride unless explicitly asked
- When the task asks you to request a ride, request it: tap the confirm button at the bottom of the ride list (for example Choose UberX or Confirm) and complete any payment confirmation.
- Otherwise never tap that confirm button. It requests a real ride.
- A ride prompt the task did not ask for stops the run, and you ask the person.
- Never add a payment method, a tip or an Uber One subscription unless the task asks.

## Before reporting
Report each ride type with its price and arrival time as the screen shows them. Don't report the person's home, work or pickup address unless the task asks.
