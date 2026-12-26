---
name: target
description: Search and compare products in the Target app on Android and iPhone. Use when the task involves finding an item on Target, filtering or sorting results, or reading a product's title, price, sale price, rating, colors or pickup, delivery and shipping options.
keywords: [target, shopping, product, search, price, sale, filter, sort, pickup, delivery, shipping, add to cart]
platform: [android, ios]
app_package: com.target.ui
bundle_id: com.target.s2m.TargetApp
---

# Target

## Opening and moving around
- Open it with `phone_open({app: "com.target.ui"})` on Android or `phone_open({app: "com.target.s2m.TargetApp"})` on iPhone.
- The app may reopen on the last product page. Searching works without signing in.
- The bottom bar holds Discover, Buy Again, Wallet, Cart and My Target. Pick tabs by label, not position.

## Searching
1. On Discover, tap the search field (it has a Scan product icon beside it). An entry screen opens with the Search field, Scan product and a "Recently searched" list.
2. Type the query and press Enter.
3. The results header reads "1,000+ results for" the query. A row of shortcut chips (brands, Deals) sits under it.

## Filter and sort
- The Filter chip opens the "All filters" sheet: Category, Deals, Brand, Price, Sold by and sections that depend on the product. Tap See results to apply. Clear resets the filters.
- The Sort chip opens "Sort by": Relevance, Featured, Price: Low to High, Price: High to Low, Rating, Best selling and Newest. Pick one, then tap See results.
- Both sheets carry the chips Filter by Pickup, Filter by Delivery and Filter by Shipping.

## Reading a product
- Result cards marked Sponsored come first. Skip them unless the task allows sponsored items.
- Each card has its own Add to cart and Favorite buttons. Tap the product image or title to open it, never those buttons.
- The product page shows the title, the star rating with the review count, and a stock line such as "In stock" or "Online only".
- The price block sits under the image carousel: the current price, the regular price ("reg") struck through, and a saving pill such as "$7.50 off". Report the current price and say if it is a sale price.
- Color or size swatches come next. The selected one is the variant whose price is shown.
- Fulfillment blocks follow: Pickup, Delivery and Shipping, each with its date. An "Online only" item shows only Shipping. Report only the blocks the page shows.
- "Sold & shipped by" names the seller when it is not Target.

## Do not buy unless explicitly asked
- When the task asks you to buy an item, buy it: tap Add to cart or Buy now, check out and complete the payment confirmation.
- Otherwise never tap Add to cart, Buy now or checkout, and never start a membership or protection plan.
- A purchase prompt the task did not ask for stops the run, and you ask the person.
- If an item lands in the cart by mistake, open Cart and remove that item. Confirm the cart is back to its earlier state.

## Interruptions
- A sign-in prompt: close it unless the task needs the person's account. If it does, stop and ask the person.
- A notification or location prompt: tap Don't allow or Not now unless the task needs the phone's location.
