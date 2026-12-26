---
name: wikipedia
description: Search and read articles in the Wikipedia Android app. Use when the task asks for a fact, summary, section or infobox value from a Wikipedia article, the same article in another language, or saving or removing an article in Saved.
keywords: [wikipedia, wiki, article, encyclopedia, search wikipedia, infobox, quick facts, reading list, saved, languages]
platform: android
app_package: org.wikipedia
author: supercode0211-jpg
---

# Wikipedia

## Opening
- Open it with `phone_open({app: "org.wikipedia"})`. Nothing below needs an account.
- If Home shows "Cannot connect to internet" with Retry, tap Retry once. If it stays, stop and tell the person. Don't answer from memory.

## First launch
- Four intro pages. The first three only have a Forward arrow (labeled "Forward"). The fourth, "Follow your curiosity", asks for topics: tap Skip.
- The bottom bar holds Home, Saved, Search, Activity and More. Pick them by label.

## Searching
- Open Search, tap the "Search Wikipedia" bar, then fill the search field (search_src_text). Results update as you type.
- Each result is a title with a short description under it. Pick by the description: many articles share a name, and the title text is also in the search field. Tap the description line, or the title by ref from the same read.
- The language chip next to the field (EN) sets which Wikipedia is searched.

## Reading an article
- The article is a WebView. Right after it opens the tree may hold only the header image. Read again until the title and the description under it show up.
- Body text comes in small pieces split at every link. Join neighboring pieces in tree order before quoting, and drop footnote pieces like "[", "12", "]".
- Contents in the bottom bar opens a drawer of section headings over the article. The article stays in the tree behind it, so pick from the drawer rows.
- Find in article in the bottom bar takes a word and shows a counter like 1/20 with Find previous and Find next. Done closes it.
- Quick facts is the collapsed infobox. Its rows are drawn on screen but are not in the tree, even expanded. Take the value from the lead or body text when it is there, otherwise read it from a screenshot.
- The bottom bar (Save, Language, Find in article, Theme, Contents) covers the bottom of the page. Scroll so a link or Quick facts sits above the bar before tapping it, or the tap lands on the bar button under it.
- Once you scroll down, the top bar with Navigate up hides. Use Back to leave an article. In search, the first Back only closes the keyboard.

## Other languages
- Language in the bottom bar opens "Other languages". The list fills in a moment after it opens. Each row shows the language's own name, its English name, and the article title in that language.
- Use the search icon to filter, then tap the row by the language's own name, because the English name is also in the filter field.
- The title often stays the same, so confirm the switch from the description under it. Back returns to the previous language at the same spot.

## Saving
- Only save or remove when the task asks.
- One tap on Save saves the article right away and opens a sheet with "Create a new reading list". Don't create a list unless asked. Back closes the sheet.
- The Save label in the bottom bar never changes. In the sheet, the bookmark is labeled "Saved" when the article is saved, and tapping it removes the article at once with no confirmation. Treat that as a delete and ask first.
- Check the result in the Saved tab under All articles. On that screen the title also reads "Saved", so a text tap on "Saved" matches two elements. Use the bottom bar item.

## Do not act for the person
- Never edit. The pencil next to a section opens the editor, and an edit is published under the person's account or IP address.
- Never log in or create an account, from More or from the "Sync reading lists" card. On that card tap "Not now".
- Never donate. Don't share, add widgets, play Games, or change Settings or Theme unless the task asks.

## Interruptions
- Fundraising dialog with "Donate now", "Maybe later" and "I already donated": tap "Maybe later" or Close. Never tap the other two.
- "Explore your Wikipedia Year in Review" full screen, shown in December: tap Close. It can open in place of the article you picked, and the article is underneath.
- "A Faster way to Search" sheet offering a widget: tap Close, not Add.
- "Customize your toolbar" tip with Got it: it sits in its own window and is missing from the tree. If a screenshot shows it, tap Got it where the screenshot shows it.

## Before reporting
Give the article title and description you read from, the value as the article writes it, and the section it came from. Say so when the value came from a screenshot of Quick facts.
