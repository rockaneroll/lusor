---
name: naver
description: Search web results, places, shopping listings, news, and blogs in the Naver (네이버) app on Android and iPhone. Use for read-only Korean search and place detail lookup without writing reviews, posting comments, sharing location, or signing in.
keywords: [naver, 네이버, search, 검색, news, 뉴스, blog, 블로그, place, 플레이스, shopping, 쇼핑, korea, 한국]
platform: [android, ios]
app_package: com.nhn.android.search
bundle_id: com.nhncorp.NaverSearch
---

# Naver (네이버)

## Opening and moving around
- Open the app with `phone_open({app: "com.nhn.android.search"})` on Android or `phone_open({app: "com.nhncorp.NaverSearch"})` on iPhone.
- The home screen displays the green Naver search bar (검색어를 입력해주세요 / Enter search query) at the top, followed by shortcut icons and feed tabs such as 홈 (Home), 쇼핑 (Shopping), 클립 (Clip), and 콘텐츠 (Content). Pick controls by label, not position.
- Dismiss startup banners or update prompts with 닫기 (Close) or 나중에 (Later).

## Core tasks
1. Tap the search bar, type the Korean or English query, and submit.
2. Use the horizontal result tabs under the search bar to focus the query: 통합 (All), 플레이스 (Place), 쇼핑 (Shopping), 블로그 (Blog), 뉴스 (News), 이미지 (Images), or 지식iN (Q&A).
3. Skip sponsored cards labeled 광고 (Ad) or 파워링크 (Power Link) unless the task asks for sponsored listings.
4. Open the matching place, article, blog post, or product card to read titles, ratings, review counts, prices, hours, or published dates directly from the page.

## Guardrails and interruptions
- Stay read-only. Never write reviews, leave comments (댓글), click like/subscribe, start turn-by-turn navigation, buy through Naver Pay (네이버페이), or share the phone's own location without explicit user approval.
- Dismiss Naver login prompts (로그인) with 닫기 (Close) unless the task explicitly needs the user's account; if it does, stop and ask the user to sign in.
- Tap Don't allow (허용 안 함) on location, notification, or microphone prompts unless required; ask the user before enabling location.

## Before reporting
Report the query used along with exact titles, sources, dates, prices, or place details (rating, review count, hours, address) as shown on screen.
