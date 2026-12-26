---
name: talabat
description: Look up restaurants, menus, item prices, delivery fees and order totals in the talabat food delivery app on Android, in Arabic or English. Use when the task involves talabat, finding or comparing restaurants on it, the full cost of an order with its fees, or filling a talabat cart without checking out.
keywords: [talabat, طلبات, food delivery, restaurant, menu, delivery fee, service fee, minimum order, cart, total, price, arabic, egypt, middle east]
platform: android
app_package: com.talabat
author: ahmednfwela
---

# talabat

## Opening
- Start with `phone_open({app: "com.talabat"})`. If it asks for a sign in, stop and hand it to the person.
- The app runs in Arabic or English. Keep the language it is in. Labels and the left to right order change with it, but element ids stay the same, so prefer `res`.
- Labels are in `desc`, not `text`. In Arabic the digits are Arabic too: "٤.٩ stars" is 4.9.
- The home search bar changes its hint every few seconds, which makes refs stale. On the home screen tap by `res`: `HomeScreen.entrypoints.food` opens restaurants.

## Search
- From the food list tap `FoodListScreen.searchField`. The search page opens without focus, so fill `SearchScreen.searchBar` by `res`, check that the field holds your words, then press Enter.
- Type in Latin letters, even when the app or the request is in Arabic. "feteer" and "shawarma" find nearly the same places as "فطير" and "شاورما". Filling Arabic text can fail and leave the field empty.
- A result ending in "Advertisement" (إعلان) is sponsored. Leave it out of a comparison, but open it if it is the restaurant the person named.
- The delivery time and fee are drawn on the card and missing from the UI tree. Read them from a screenshot or on the restaurant page.
- Tap the restaurant name to open it. Lower down, the card has dish photos that open a dish instead.

## Restaurant page
- Rating, delivery time and delivery fee are in the header.
- `menu_categories_icon` lists the menu sections, which is the quickest way through a long menu. The menu search needs the menu's own language: "sauce" finds nothing on an Arabic menu.
- Tap a dish name to read it. The plus on its photo adds it to the cart in one tap. An arrow there means the dish has options and opens them first. In the menu list a whole row is one element, so tap the name or the plus by position from a screenshot.

## Dish page
- Choose every group marked Required (مطلوب). Until then the add button shows 0.00 and adds nothing.
- The add button and the menu's View cart button share the id `ds_button_price`. To open the cart, tap the element whose `desc` is `FoodMenu.viewBasket`.

## Cart
- Before you add anything, check what is already there. The food list and search page show a bag (`bag_icon_button`) only when the cart has items. Leave those items as they are.
- After you add a dish, confirm the count on View cart. If a tap seems to do nothing, check the count before you try again, or you may add the dish twice.
- The cart holds one restaurant. If "Start a new cart?" appears, tap Cancel and ask the person, because starting a new one clears the old one. Reading prices at another restaurant is safe.
- Below the minimum order, View cart and Checkout are gray but look normal in the UI tree, and a tap on View cart does nothing. Look for "Add EGP 5.00 to start your order" (أضف منتجات بقيمة). The bag still opens the cart.
- Scroll the cart to Payment summary (ملخّص الدفع) for the subtotal, delivery fee, service fee and total. You do not need checkout to get the full cost.
- Payment summary can show two columns of prices with no labels in the UI tree. The one with 0.00 delivery is the price with a talabat pro subscription. Take a screenshot, report the outlined column, and never tap the other one.
- To remove a dish, take a screenshot and tap the bin beside its count. The bin has no label and removes the last one at once, with no confirmation. An empty cart says "There's nothing in your cart yet" (سلتك فاضية).
- If you added a dish only to read a price, remove it and check that the cart is as you found it.

## Where to stop
- This skill ends at the cart. The steps after `button.checkout` are untested. If the person wants to order, give them the restaurant, items, delivery address label and total, and let them finish.
- talabat pro is a paid subscription, and its Join pro (اشترك) button is on the home, restaurant, cart and account pages. Subscribing, vouchers, card offers, group orders, and changes to the address or payment are out of scope.

## Before reporting
Give names, ratings, times, fees and prices as shown, with the currency. Leave out the address label, recent searches, past orders, points and account details.
