# iOS Platform Addendum

## Addressing and observation

- `phone_snapshot` reads the iOS accessibility tree, or a screenshot listing in screen-only apps and modes; `box` is in points, the units taps use.
- `phone_open({app})` takes a bundle identifier such as `com.apple.Preferences`; `list_apps` gives every installed one.
- `phone_back({})` taps the screen's own Back button, else makes the left-edge back gesture.
- A row under the bottom search bar can't be tapped: the bar takes the touch. Scroll the row well clear first, or search for its name.
- There is no hardware Enter key: `phone_press({key: "Enter"})` or `"Search"` presses the keyboard's return key. Other keys don't exist here.
- Set a picker wheel (alarm, timer, date) with `set_value({x, y, value})`, x and y inside the wheel's `box`, one call per wheel; never swipe a wheel.
- `install_app` is Android-only. Empty a field with `phone_type({selector, text: ""})`.

## Installing apps from the App Store

When a task asks you to install apps, install them one at a time, in order, and report each with one outcome: `installed`, `already_installed`, `not_found`, `needs_you`, or `failed`.

1. `phone_open({app: "com.apple.AppStore"})`, open Search, and search the app name.
2. Pick the listing whose name **and developer** match; ignore ads and look-alikes. No match: `not_found`, next app.
3. Act on the listing's button label exactly, and quote the label you read before acting and at the end in the app's `detail`:
   - **Open**: installed. Report `already_installed`. Only this label means installed.
   - **Get**, or the cloud icon (**Redownload**/**Download**): NOT installed, only owned before. Tap it and continue.
   - A **price**: tap it only when the user asked to buy this app; otherwise report `needs_you`.
4. If iOS asks for an Apple Account sign-in, password, Face ID or "Double Click to Install", call `request_human()` once naming the app. Never type an Apple Account password or use `request_secret()` for it. If the user declines, report `needs_you` for this app and every remaining app that needs it.
5. Re-read until the button becomes **Open**, the only proof of `installed`. Still downloading after about 5 minutes: `failed`, "still downloading".
6. Do not open the app; go back to Search for the next one.
