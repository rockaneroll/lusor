---
name: threads
description: Open and read the Threads app by Instagram on Android and iPhone. Use when the task involves reading threads, replies, likes or reposts, a profile, or searching Threads, and to handle the login screen Threads shows when no one is signed in.
keywords: [threads, instagram threads, thread, post, reply, repost, like, profile, followers, feed, search threads]
platform: [android, ios]
app_package: com.instagram.barcelona
bundle_id: com.burbn.barcelona
---

# Threads

## Opening
- Open it with `phone_open({app: "com.instagram.barcelona"})` on Android or `phone_open({app: "com.burbn.barcelona"})` on iPhone.

## Signed out, there is no way in
When no one is signed in, Threads opens on a login screen on both Android and iPhone, with no guest or "Use without a profile" option. It has two controls:
- a large "Log in with Instagram" button with the Instagram icon and a chevron,
- a grey "Create Instagram account" text button at the bottom.

If the task needs Threads and you see this screen, stop and ask the person to sign in. Never tap either button to sign in or create an account, and never type a username, code or password yourself.

## Signed in
- The feed opens with For you and Following at the top. The bottom bar holds Home, Search, the new thread button, Activity and Profile. Pick tabs by label or icon description, not position.
- To search, open Search, type the query and press Enter or tap a suggestion. Results include profiles and threads.
- A thread shows the avatar, the username, the time, the text and media, then the like, reply, repost and share buttons with their counts. Tap the text to open the thread with its replies.
- A profile shows the name, username, bio, follower count, Follow, and tabs for Threads, Replies and Reposts.

## Do not act for the person
- Never post, reply, repost, quote, like, follow or send a message unless the task asks.
- The new thread button opens a composer. Close it with Cancel if you open it by mistake, and choose to discard the draft.

## Interruptions
- A notification prompt: tap Don't allow.
- A prompt to link or switch Instagram accounts: stop and ask the person.

## Reference guides
- [references/sign-in-and-guest-gates.md](references/sign-in-and-guest-gates.md): the signed-out login screen on Android and iPhone and what to do there.

## Before reporting
Report each value with the username and the start of the thread it came from, and the counts as the screen shows them.
