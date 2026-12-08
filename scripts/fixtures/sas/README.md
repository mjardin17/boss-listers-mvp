# SAS fixtures

Hand-trimmed excerpts that follow the ids and classes Amazon's public pages use (productTitle, bylineInfo, corePrice_feature_div,
tabular-buybox, productDetails tables, detailBullets list, aod-offer panel, s-search-result cards). They are NOT saved copies of
live pages: Amazon answered the build box with an empty bot-challenge page (HTTP 202) on 2026-12-05, so no full live page could be
saved. The title / byline / rating markup in `product-amazon-sold.html` is real markup returned for ASIN B07FZ8S74R on 2026-12-05;
everything else is written to the same structure. The tests prove the parsers read that structure. They do not prove Amazon's
current page still matches it: when a live lookup returns fewer fields than expected, send the saved HTML (browser "Save page as")
through `node scripts/sas-lookup.js --page file.html` and fix the parser against the real page.

## Real-page fixtures (`real-*.html`)

Added 2026-12-07. These ARE real Amazon product-page markup: trimmed copies of Internet Archive (Wayback Machine) snapshots of
public amazon.com/dp pages (snapshot date is in the first comment of each file). Tokens, cookies, hidden form inputs and scripts
were removed. Amazon blocks live requests from the build box and from Josh's PC with the plain script, so these snapshots are the
only real pages the parsers have been tested on. What they showed that the hand-made fixtures did not:

- Visitors with no delivery location get "To see product details, add this item to your cart": NO Buy Box price on the page. The
  parser falls back to the lowest new offer ("New (13) from $21.42") or the Frequently Bought Together price for this item, and says so.
- Details live in `a-keyvalue prodDetTable` tables inside long expanders; a label can repeat (a 2-measure and a 3-measure Item Dimensions).
- Some items give only two measures (bottles): width x height.
- The weight can be in kg; seller can be "Amazon Resale" (Amazon's own used goods).
- Not covered: the offers panel (`/gp/aod/ajax`) and search results pages are not archived, so those parsers still rest on the hand-made fixtures.

| File | ASIN | What it shows |
|---|---|---|
| real-B085DTZQNZ.html | Owala FreeSip bottle | No Buy Box winner, price from "other sellers", 2-measure size, 20K+ bought |
| real-B00NHQFA1I.html | LEGO Classic brick box | price from the other-sellers line, Amazon.com is the seller, kg weight |
| real-B000B6MKMO.html | Hot Wheels 10-pack | Amazon Resale holds the Buy Box, Frequently Bought Together price |
| real-B07B6ZN7P8.html | LeapFrog book | no price shown at all, repeated Item Dimensions rows |
| real-B00MNV8E0C.html | Amazon Basics AA 48-pack | Amazon's own brand, Amazon.com sells it |
| real-B07FZ8S74R.html | Echo Dot 3rd gen | currently unavailable, no rank |
| real-B00000IZKX.html | Slinky | small cheap item, no price shown (type one), rank 164 |
| real-B0149MC426.html | Magic 8 Ball | small cheap item, no price shown |
