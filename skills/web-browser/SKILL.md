---
name: web-browser
description: Open websites in a phone web browser such as Safari, Chrome, Brave, Samsung Internet, Firefox, Edge, Opera or DuckDuckGo, on Android or iPhone. Use when the task names a website, web address or URL (such as example.com), or asks to open, visit, go to or browse a site or the web in any browser.
keywords: [browser, website, url, address, web page, new tab, safari, chrome, brave, samsung internet, firefox, edge, opera]
platform: [android, ios]
app_package: [com.android.chrome, com.brave.browser, com.sec.android.app.sbrowser, org.mozilla.firefox, com.microsoft.emmx, com.opera.browser, com.duckduckgo.mobile.android]
bundle_id: [com.apple.mobilesafari, com.google.chrome.ios]
---

# Web browsers

## Opening a site on another domain
On Android, unless the task names another browser, call `phone_open({url})` with the address. It opens the site in a new Chrome tab without touching the tab in front, and returns the address once it has loaded.

If that call fails or isn't available:
1. Open a new tab first. Tap the tab switcher (the button that shows the tab count) and then its new tab button ("+" or "New tab"), or choose "New tab" in the browser menu. If neither is visible, press Home, long-press the browser's icon and choose "New tab".
2. Type the address in the new tab's address bar.
3. Press Enter to load it.

Never type a different domain into a tab that is already open, including the one in front.

## iPhone
A web address can't be opened in one call on an iPhone. Unless the task names another browser, use Safari.
1. Open the browser: `phone_open({app: "com.apple.mobilesafari"})` for Safari, or `phone_open({app: "com.google.chrome.ios"})` for Chrome.
2. Open a new tab. In Safari, tap the tab switcher (two overlapping squares, bottom right), then "+". In Chrome, tap the tab switcher (the square with the tab count) and then "+" or New Tab.
3. Tap the address bar, type the address, and submit it with `phone_press({key: "Enter"})`.

- Safari's address bar is at the bottom of the screen by default. Some phones move it to the top, so find it by its label (Address, or "Search or enter website name"). Chrome's address bar is at the top.
- A page row under Safari's bottom bar can't be tapped, because the bar takes the touch. Scroll the row well clear of the bar first.
- An "Open in the app" banner at the top of a page, or an "Open in" dialog: close the banner with its X, or tap Cancel. Stay in the browser unless the task asks for the app.
- Reader view and the desktop site: in Safari, tap the page menu button in the address bar ("aA" or the page icon), then Show Reader or Request Desktop Website. In Chrome, open the menu (three dots) and choose Request Desktop Site.

## Staying on the same domain
Following a link or a search on the site the current tab already shows may stay in that tab, unless that tab shows Lusor.

## A tab showing Lusor
A tab showing the Lusor app or site (lusor.ai or any of its subdomains) is the user's. Never type into it, tap in its page, press Back on it, reload it or close it. Leave it as it is and work in a new tab.

## Scrolling web pages
Never run a blind loop of `scroll("up")` calls without checking `phone_snapshot` or `phone.snapshot()` between moves. Dragging down at the top of a mobile browser page triggers pull-to-refresh, which reloads the tab and can wipe unsaved state or signed-out sessions.

Before scrolling up, check whether the page is already at the top, such as a visible header, first message, or "Scroll to bottom" button. Stop as soon as one upward scroll reveals no new content.

## Before reporting
Wait for the page to load, check the address bar shows the requested site, then read the page and report what it shows.
