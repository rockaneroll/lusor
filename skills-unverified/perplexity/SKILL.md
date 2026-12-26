---
name: perplexity
description: Search, ask questions, inspect cited sources, and browse Library or Discover in the Perplexity Android app. Use when the task involves running a web or research query, toggling Incognito Mode, checking sources, or finding past sessions.
keywords: [perplexity, ai search, answer engine, sources, citations, deep research, incognito, library, discover]
platform: android
app_package: ai.perplexity.app.android
author: NikhilRaikwar
---

# Perplexity

## Opening
- Open it with `phone_open({app: "ai.perplexity.app.android"})`.

## Home
- The top bar holds Library (top left), Incognito Mode (top right) and Discover (top right).
- Promo banners, such as "Perplexity Computer is now available" with an "Upgrade to Pro" button, may appear above recent sessions. Dismiss them with Dismiss. Never tap Upgrade to Pro.
- Recent sessions appear directly on Home, each with a More options button.
- The bottom composer holds the "Ask anything..." field, Source input and search mode selector, Computer toggle, Model selector ("Model"), Voice input, and Voice to voice.

## Asking a question
- Tap "Ask anything...", type the query, then tap Send. Send replaces Voice to voice once text is entered.
- Pressing the Android keyboard Enter key inserts a newline in the composer instead of submitting. Always tap Send.

## Search modes, attachments and connectors
- Tap "Source input and search mode selector" to open the Options sheet. Dismiss it with Close sheet or close.
- Attachments: Camera, Image, File.
- Add: Connectors & Sources.
- Modes: Search (default), Deep research, Model council (Max), and Computer (autonomous agent). Keep Search selected unless the task explicitly asks for Deep research, Model council or Computer.

## Incognito Mode
- Tap Incognito Mode in the top bar of Home to toggle private sessions. Incognito threads do not save to Library and show an expiration banner, for example "Expires in 23 hours".
- Tap Incognito Mode again to return to normal mode.

## Reading answers and follow-ups
- Wait until the workflow rollup header shows "Finished" before reading the answer text.
- Inline citation pills, such as `britannica +1` or `wikipedia +1`, appear inside the answer body.
- Below the answer: Share, Read out loud, the sources button (labeled like "10 sources"), and More options. Tap the sources button to inspect all cited links.
- Below the action row: Related follow-up prompts, and a Scroll to bottom button when scrolled up.
- The follow-up composer at the bottom uses "Ask follow-up...", Source input and search mode selector, Model, and Voice input, which becomes Send after typing.

## Library
- The top bar holds Settings, Notifications, the signed-in account handle, Search (search past sessions), and Back.
- Sections: Automations, Artifacts, Plugins, Teammates (with View all and Create new teammate), Projects (expandable), and Sessions (with Filter sessions and a New button).

## Discover
- The top bar holds Close, Discover, and Personalize feed.
- Feed filter chips: For You, Top Stories, Tech & Science, Business. Scroll horizontally for more topics.
- Story cards show title, summary, relative age, Listen, Share, and More options.

## Do not act for the person
- Ask before deleting or clearing any session, creating a teammate or automation, sharing a thread, enabling connectors or plugins, upgrading to Pro or Max, or changing account settings.
- If signed out on a login wall, stop and ask the person to sign in.

## Before reporting
Report the answer along with the source count or cited source labels as shown on screen, and mention if the query ran in Incognito Mode or Deep research.
