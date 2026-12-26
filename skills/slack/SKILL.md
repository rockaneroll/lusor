---
name: slack
description: Open the Slack app on Android and iPhone and handle its intro and workspace sign-in. Use when the task involves reading Slack channels, messages, threads or direct messages, so the agent knows the app needs the person's workspace account first.
keywords: [slack, workspace, channel, message, thread, direct message, dm, mentions, sign in]
platform: [android, ios]
app_package: com.Slack
bundle_id: com.tinyspeck.chatlyio
---

# Slack

## Opening
- Open it with `phone_open({app: "com.Slack"})` on Android or `phone_open({app: "com.tinyspeck.chatlyio"})` on iPhone.
- Signed out, a splash screen reads "Picture this: a messaging app, but built for work." with two buttons, "Go on…" and "Sign in". Tap "Sign in" to go straight to the sign-in screen.
- "Go on…" plays a four-panel intro instead. Tap "Skip intro", then Get Started.

## The sign-in wall
- The "Sign in" screen asks to "Enter your email" and lists other sign-in options. Nothing in a workspace shows before sign-in.
- Never type an email or password, and never pick a workspace or account, unless the task gives them and asks you to sign in. Otherwise stop and ask the person to sign in on the phone.
- A magic link, a code sent by email or a single sign-on page is the person's to complete. Stop and ask them.

## When the person is signed in
- Check the workspace name at the top matches the task before reading anything. The person may belong to several.
- Read the tab labels and the channel list from the screen before tapping. Open a thread with its reply count under the message.
- Report a message with its sender, channel and time as the screen shows them.

## Do not act for the person
Sending a message, reacting, joining or leaving a channel, and editing or deleting anything act in the person's name. Do them only when the task asks for that action in that place. Don't change the person's status or notification settings.

## Interruptions
- A notification prompt: tap Don't allow unless the task asks for notifications.
