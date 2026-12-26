---
name: x
description: Open and read the X (formerly Twitter) app on Android and iPhone. Use when the task involves reading posts, a profile, replies, likes or reposts, searching X, or checking trends, and to handle the sign-in screen X shows when no one is signed in.
keywords: [x, twitter, tweet, post, repost, retweet, reply, like, profile, followers, timeline, trends, search x]
platform: [android, ios]
app_package: com.twitter.android
bundle_id: com.atebits.Tweetie2
---

# X

## Opening
- Open it with `phone_open({app: "com.twitter.android"})` on Android or `phone_open({app: "com.atebits.Tweetie2"})` on iPhone.
- On the first launch on Android, X may ask for notification permission. Tap Don't allow.

## First launch on iPhone
On iPhone, X first opens on a notifications screen headed "Never miss a moment" with "All notifications", "Only important" and Next. It takes two taps on Next to get past it.
1. Tap Next. The system notification prompt opens. Tap Don't Allow.
2. X returns to "Never miss a moment", now showing "All notifications Tap to fix". Ignore the note and tap Next again.
3. The welcome screen "See what's happening" opens.

## Signed out, there is no public feed
When no one is signed in, X opens on a welcome screen with "See what's happening" and sign-in options only. On Android it shows:
- a Google button and an email button, both icons with no text label,
- a "Continue with Phone" button,
- a "Login with username" bar at the bottom, with Terms, Privacy Policy and Cookie Use links.

On iPhone the same screen shows "Continue with Phone" and other account sign-in options, with no guest option.

If the task needs X and you see this screen, stop and ask the person to sign in. Never pick a sign-in option or type a phone number, email, username, code or password yourself.

## Signed in
- The home timeline has two tabs at the top, For you and Following. The bottom bar holds Home, Search, notifications, messages and more. Pick tabs by label or icon description, not position.
- To search, open Search, type the query and press Enter. Results split into tabs such as Top, Latest, People and Media.
- A post shows the display name, the @handle, the time, the text and media, and a row with the reply, repost, like and view counts. Tap the post text to open it with its replies.
- A profile shows the name, @handle, bio, the Following and Followers counts, Follow, and tabs for Posts, Replies and Media. A pinned post comes first.

## Do not act for the person
- Never post, reply, repost, quote, like, bookmark, follow, block or send a message unless the task asks.
- Never start a Premium subscription. Close its offers with the X or "Not now".
- A post with a sensitive content warning: stop and ask the person before revealing it.

## Reference guides
- [references/sign-in-and-guest-gates.md](references/sign-in-and-guest-gates.md): the iPhone notifications onboarding, the signed-out welcome screen on each platform and what to do there.

## Before reporting
Report each value with the @handle and the start of the post it came from, and the counts as the screen shows them (for example 12.4K).
