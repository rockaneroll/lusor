# Android Platform Addendum

The current binding is Android.

## Addressing and observation

- `phone_snapshot` reads the Android view hierarchy. An element's `res` is its resource id after the `/` (`search_src_text`), and `box` is in screen pixels.
- Open an app by its package id, `phone_open({app: "com.android.settings"})`, never by searching the launcher's app drawer. For an app not on the screen, `list_apps` gives every installed package id. `phone_open({url})` opens a website in a new Chrome tab.
- Lists: a read holds only the rows on screen; Android loads and drops rows as you scroll, so no single read shows the whole list or its total.

## Keys and capability tier

- `phone_back({})` taps the screen's Back button, else presses the Back key. `phone_press({key})` sends Enter, Search, Backspace, Tab, Escape or an arrow key; with a `selector` it taps that field first.
- A raw keycode runs inside a script: `await tools.key({ keyCode: 61 })`.
- To close an app completely, run `await tools.kill({ app })` inside a script; to restart it, kill it, then `phone_open`. It needs privileged execution on this device. If it is refused, leave the app with `phone_back` or `phone_home`.
- `type_secret(...)`: available only when the vault and device redaction capability are present.
