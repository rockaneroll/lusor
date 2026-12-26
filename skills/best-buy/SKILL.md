---
name: best-buy
description: Search and compare products in the Best Buy app on Android and iPhone. Use when the task involves finding an item on Best Buy, filtering or sorting results, or reading a product's title, model, SKU, price, rating, pickup or shipping options.
keywords: [best buy, bestbuy, electronics, product, search, price, rating, reviews, filter, sort, pickup, shipping, open-box]
platform: [android, ios]
app_package: com.bestbuy.android
bundle_id: com.bestbuy.buyapp
---

# Best Buy

## Opening and moving around
- Open it with `phone_open({app: "com.bestbuy.android"})` on Android or `phone_open({app: "com.bestbuy.buyapp"})` on iPhone.
- Searching works without signing in.
- The bottom bar holds Home, Shop, Discover, Wallet, Account and Deals. Pick tabs by label, not position.

## Searching
1. Tap the "Search Best Buy" field in the header and type the query.
2. Live suggestions appear under the field. There is no Search button, so press Enter to run the query as typed.
3. The results page is titled with the query and the result count in brackets.

## Filter and sort
- Tap "Filter & Sort" under the store and delivery bar. Quick chips next to it (Brand, On Sale, Clearance and others) apply one filter each.
- The "Filter & Sort" drawer has sort options at the top: Best Match, Best Selling, Best Discount, Price Low to High, Price High to Low, Customer Rating and New Arrivals. Filter sections such as Brand, Category and Sold & shipped by follow.
- Tap "See N results" to apply, "Clear all" to reset, or the X to close.

## Reading a product
- The results start with an ad banner and a "Featured products / Sponsored" carousel, and the first result may be Sponsored too. Skip sponsored items unless the task allows them.
- Each result card has an inline Add to cart button. Tap the product title to open it. A badge such as "Best Selling" opens a drawer, not the product.
- The product page shows the title, then "Model:" and "SKU:", then the stars with the rating and the review count in brackets, then "Sold by" and the price in large type.
- "Customers are saying" is an AI summary of reviews, not a review. Report it as a summary if you use it.
- Availability cards follow, one for Pickup and one for Shipping, each with its price and date. The store panel under them names the pickup store and stock. Don't report the store name or the "Ship to" code unless the task asks: they show where the phone is.
- "More options from Best Buy" lists Open-Box prices. Keep them apart from the new price.
- A sticky bar at the bottom always shows the price and Add to cart. Its tabs Top, Product details, Reviews and Questions jump down the page.

## Do not buy unless explicitly asked
- When the task asks you to buy an item, buy it: add it to the cart, check out and complete the payment confirmation.
- Otherwise never tap Add to cart or checkout, and never add a membership or protection plan.
- A purchase prompt the task did not ask for stops the run, and you ask the person.
- If an item lands in the cart by mistake, open the cart and remove that item. Confirm the cart is back to its earlier state, since it may already hold the person's items.

## Interruptions
- A sign-in prompt: close it unless the task needs the person's account. If it does, stop and ask the person.
- A notification or location prompt: tap Don't allow or Not now unless the task needs the phone's location.
