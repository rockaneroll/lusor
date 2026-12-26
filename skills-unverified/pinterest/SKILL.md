---
name: pinterest
description: Find, save and share ideas in the Pinterest Android app. Use when the task involves searching Pinterest for ideas, filtering results to pins, videos, boards or profiles, opening a pin to read its title, source and creator, saving or removing a pin, finding saved pins and boards, or sending a pin to a friend or another app for recommendations.
keywords: [pinterest, pin, pins, board, boards, save, idea, inspiration, mood board, share pin, send pin, recommendations, saved pins]
platform: android
app_package: com.pinterest
author: Vivekagent47
---

# Pinterest (Android)

## Opening and moving around
- Always start with `phone_open({app: "com.pinterest"})`, even when Pinterest is already on screen. A tap before that is refused because the task did not open the app.
- The bottom bar holds Home, Search and Saved (Saved shows the account avatar). Pick tabs by label, not position.
- Home shows a pin feed with Create (+) and Inbox at the top right.
- A full screen promo can cover Home on launch (for example a vision board campaign). Close it with "Close screen". Close "Visit" ads and sponsored spotlights; never tap them.
- Pins are image tiles with no visible text. Read each pin from its description, which starts "Pin from <source>" and often holds "Title:" or "This may contain:".
- A pin page can hide the bottom bar. Tap Back (top left) to return to the list and the tabs.

## Search
1. Open Search and tap the "Search for ideas" field. Recent searches appear below it; ignore them unless the task asks.
2. Type the query. Autocomplete suggestions appear; tap one, or press Enter to search the exact text.
3. Results show a row of guide chips under the search bar (for example "Less AI" and style words). Tap a chip only if the task asks to narrow results.
4. To change the result type, tap Filter (top right of the search bar). The "Filter by" sheet has radio rows All Pins, Videos, Boards and Profiles. Pick one and tap Confirm. Filter then shows a "1" badge. To reset, reopen Filter, pick All Pins and Confirm, or tap "Clear all".
5. Board results read "Board: <name>. <owner>. <n> Pins. <age>".
- If Search reopens on the previous results, tap the query text at the top to edit it.

## Pin page
Tap a pin to open it. Under the image:
- React (heart, with a count), comments, Share via, More actions (three dots) and Save on the right.
- The creator's name opens their profile. "Visit site" opens the source website outside the app.
- "More to explore" below lists similar pins.
- More actions holds Follow <creator>, Copy link, Download image, Add to collage, "See less" options and Report. On a pin you saved it also holds Edit.
- React: one tap adds a Love reaction (the button reads "liked" and the count goes up by one). Tap it again to remove it ("not liked"). A long press does the same as a tap; there is no reaction picker.
- Visual search: the lens button on the image ("Button: Visual search") opens similar pins in a sheet below the image, with Close at the top left. The camera button in the Search bar ("Open camera for visual search") needs camera access. If it shows "Allow camera and photo access" with "Allow in Settings", stop and ask; never change permissions.

## Comments
1. Tap the comments button ("<n> comments, comment, button"). The first time, an "A few reminders..." sheet opens; tap OK.
2. The comment screen shows existing comments or "No comments yet", a row of quick reply chips (emoji, "Love it!", "Mind. Blown."), and an "Add a comment" field with sticker, photo and "Post comment" buttons.
3. Type in "Add a comment" and tap "Post comment". The comment appears at the top with "now", Reply, React and More options.
4. To delete your own comment: tap its More options (three dots beside React), Delete, then Delete again on "Are you sure?". "No comments yet" returns if it was the only one.
- A quick reply chip posts at once. Ask the person before tapping one, as for any comment.

## Save and remove
- Tap Save to save a pin. On an account without boards it saves at once and the button changes to "Profile"; tapping that button opens Saved.
- On an account with boards, Save opens a "Save to" sheet listing the boards, suggested new boards with Create, Profile, and "Create new board". Tap the board the task names. The Save button then shows the board name with a dropdown beside it.
- To move or delete a saved pin: open it, tap More actions, then Edit. The "Edit Pin" sheet shows Board (tap to change) and "Delete this Pin". Delete asks "Delete Pin?" with Cancel and Delete, then shows "Deleted!".
- Saved has Pins, Boards and Collages tabs, a "Search your Pins" field, and "Your saved Pins" newest first. Pins without a board are under "Unorganised ideas" on the Boards tab.
- Create (+) on Home or Saved offers Pin, Collage and Board. Creating and deleting boards, creating a pin and Inbox messages are in [references/boards-pins-and-messages.md](references/boards-pins-and-messages.md).

## Share a pin
1. On the pin page tap Share via. The sheet opens with "Share Pin link".
2. The first row holds Pinterest contacts and Search ("Search for people on Pinterest", which opens a "Send to" sheet with a "Search for people" field).
3. Tapping a contact only selects it, and a Send button appears. Nothing is sent until Send is tapped.
4. The second row lists other apps such as WhatsApp, Copy link, Telegram, Messages, Instagram, Gmail, Snapchat and X. Scroll it sideways for More.
5. Copy link shows "Link copied." and sends nothing.
- If the toast reads "Unable to send message because of recipient's message settings" or "Failed to share with 1 conversation", the pin was not sent. Report it; do not retry with another person.

## Do not act for the person
- Ask the person before you send a message or pin, share to another app, post a comment, react, follow, save, or create, edit or delete a pin, comment or board, unless the task already asks for that exact action.
- Confirm the exact recipient name with the person before tapping Send.
- Never change app or phone permissions, and never pick a photo the person did not name.
- Keep recent searches, contact names and the account name out of reports unless the task needs them.

## Signed out
If Pinterest opens on "Create a life you love" with an Email field and "Continue with Google", no one is signed in and nothing else is reachable. Stop and ask the person to sign in unless the task gives sign-in details. After any sign-in, go to Home first: tap Back if a pin page opened, then Home, and wait for the feed with Create and Inbox.

## Reference guides
- [references/boards-pins-and-messages.md](references/boards-pins-and-messages.md): creating a private board, saving to it, deleting it, the photo access prompt when creating a pin, and reading or sending Inbox messages.
- [references/sign-in-and-signup.md](references/sign-in-and-signup.md): the signed-out start screen, the Log in sheet, Google account login, the invalid email error, signing out, and reading these screens from screenshots because the tree read fails there.

## Before reporting
Give each pin's title or description and source as shown, and say whether an action finished from its result: the Save button reading "Profile" or a board name, a "Link copied." or "Deleted!" toast, or a share error toast.
