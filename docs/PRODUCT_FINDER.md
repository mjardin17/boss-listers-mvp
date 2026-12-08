# Product finder

Finds products that really sell, shows where to source them, and works out the eBay profit. Research and drafts only: nothing here posts, buys, lists or contacts anyone. No keys are read or needed.

## What counts as evidence (all real pages, nothing invented)

| Evidence | Source | What it tells you |
|---|---|---|
| Amazon rank, price, rating, review count | Amazon Best Sellers / New Releases pages (public) | What sells now on Amazon, in each category |
| Search trend + traffic | Google Trends daily RSS | Whether the product name is trending today |
| Source price + orders ("900+ sold", stars, free shipping) | AliExpress public search pages | A real cost and proof the source product sells |
| eBay asking prices (optional) | Official eBay Browse API, only when `EBAY_APP_TOKEN` is set | Real eBay prices of the same product (asking, not sold) |

Not available: eBay SOLD prices. The old Finding API is gone, Marketplace Insights is closed to normal developer accounts, and BossListers does not scrape ebay.com. Until an eBay token is set, the eBay sell price is an ASSUMPTION (90% of the Amazon price, editable) and every result says so. Listofa AI's "Top Money Makers" asked an AI model to make up the numbers; that was not ported.

## How a result is built

1. Read the Best Sellers page for each chosen category (rank = Amazon's own sales ranking).
2. Skip what cannot be resold: digital plans, Amazon's own devices, 10 lb or heavier goods, eBay-restricted health or weapon items (`lib/research/filters.js`).
3. VeRO screen (`lib/listofa/vero.js`). A brand-name item gets no look-alike sourcing, only a **max buy price** (buy genuine stock at or under it).
4. For plain items, search AliExpress with a short generic phrase. A hit counts only if it has most of the product words, is not an accessory, has 50+ orders and 4.3+ stars. Cost = median of the top 3 by orders. A source under 12% of the Amazon price is dropped as probably a different product.
5. Profit with Listofa's eBay rules (13.25% + $0.30, 2% promoted, postage default $6.50): net profit, ROI, margin, max buy price.
6. Rank: sourced with a real profit first, then items with a workable max buy price, then the rest (hidden). Within a group by demand + profit.

## Use it

- Page: `/research` (owner sign-in, linked from Stock). Pick up to 2 categories, press Find products (about a minute). "Make listing" saves an unlisted stock DRAFT (quantity 0, no photo, unapproved) with the evidence in the description. Approve and photograph it on the Stock page.
- PC or box: `node scripts/research-products.js --categories toys-and-games,tools,sports --per 15 --source 8 --lookups 12`. Writes `research-output/latest.txt` and `latest.json` (git-ignored). Load the JSON on the page with "Load a PC run" if a cloud server is blocked.
- Categories: `node scripts/research-products.js --list`.
- API: `POST /api/research/run`, `GET /api/research/run` (last run), `POST /api/research/draft { item, dryRun? }` (owner session).

## Limits to keep in mind

- Amazon and AliExpress rate-limit. The finder pauses between pages and stops asking AliExpress after two bot checks in a row; a blocked source is shown as blocked, never filled in.
- AliExpress prices are the lowest variant ("from" price). Shipping is included only when the page says free shipping.
- The AliExpress match is a text match. Always open the source link and compare photos. Amazon brand-name products often have patented or trademarked designs; list a plain unbranded version only.
- Amazon rank shows demand on Amazon, not on eBay. Check eBay's active and sold listings yourself (Seller Hub Product Research) before buying stock.

Tests: `scripts/test-research.js` (fixtures are real page excerpts in `scripts/fixtures/research`).

## Can I sell this? (GREEN / YELLOW / RED)

Every finder result, and a box at the top of `/research`, gets a sell check.

| Verdict | Meaning |
|---|---|
| GREEN | No match on the cached official lists, and no matching CPSC recall. This is a screen, not a guarantee. |
| YELLOW | Allowed only with conditions (eBay eligibility, required certificates, used-only rules, a VeRO brand, children's product safety / CPSIA, a possible related recall). The result says what proof is needed. |
| RED | Prohibited or too risky (banned category, recalled product, VeRO look-alike, counterfeit or "Brand-style" wording). |

Sources (official pages cached in `lib/research/policy-cache/` with the URL and the date they were fetched, 2026-12-05 America/New_York):

- eBay prohibited and restricted items policies (product safety, eligibility, cosmetics, used clothing, drugs, hazardous materials, weapons, firearms, gift cards, counterfeit, food, tobacco, alcohol, medical devices, digital items, knives, and others)
- eBay Verified Rights Owner (VeRO) participant profiles list (the official page says this list is not complete)
- Listofa's existing VeRO screen (used for brands like Disney that are not on the official profile list)
- Live CPSC recalls API (`https://www.saferproducts.gov/RestWebServices/Recall`, no key), documented at CPSC.gov

A look-alike listing that uses a brand name ("Owala-style") is RED. Sourcing a cheaper unbranded copy of a branded Amazon bestseller is YELLOW: do not use the brand name, logo or trade dress.

`POST /api/research/sellability` `{ title, brand? }` (owner session) runs the same check by itself.

## Amazon check (SellerAmp-style): `/research`, top card

Type a **product name, Amazon link, ASIN, or barcode (UPC / EAN)**, or add a **photo**. It reads the public Amazon pages (no login, no cookies) and shows, for that one product:

- **Estimated sales a month** from the Best Sellers Rank, with a range. Amazon's "X+ bought in past month" badge is used as a floor when it is higher.
- **Sellers**: new offers split FBA / FBM / Amazon. A big red banner says **AMAZON SELLS THIS ITEM**.
- **Your likely share** of those sales (Buy Box weighted toward FBA and toward Amazon when it sells).
- **Fees and profit** for three ways to sell, per sale and per month, with a winner by monthly profit:
  - **Amazon FBA**: referral fee by category, FBA fulfillment by size/weight tier and price band (holiday peak card in season, plus the 3.5% fuel/logistics surcharge), monthly storage, inbound placement fee, your shipping to Amazon and prep.
  - **Amazon FBM**: referral fee plus USPS Ground Advantage from **New Bedford MA 02740** (zone is a setting), box and tape.
  - **eBay**: the existing Listofa fee maths (13.25% + $0.30, promoted 2%).
- **ROI, cash tied up in stock, days to sell the stock, turns a year**, and a flag when it will probably sit more than 90 days.
- **Alerts**: Amazon on the listing, hazmat / lithium batteries / liquids, oversize, no package size on the page, restricted or brand-gated (uses the Can I sell this? check and VeRO), category approval, price under $10, too many FBA sellers, estimates that are rough.

Type "What I'd pay each" to see profit and the winner. Without it you get the **break-even buy price** per way to sell and no invented profit. Changing the cost, postage zone, stock size or typing the package size recalculates **without asking Amazon again**.

### How each lookup works

| You give | What happens |
|---|---|
| ASIN or Amazon link (amazon.com only) | product page, then the offers list |
| Barcode | the check digit is verified, Amazon search by the number, top non-sponsored result. The page says "confirm it is the same product". |
| Product name | Amazon search, top non-sponsored result (other matches are listed to switch to) |
| Photo | the barcode in the photo is read **locally** (no key, no network). If there is none, the app's existing vision model (OpenAI / Anthropic key, else local Ollama) names the product and it is searched by name. |
| Saved page | a page saved from your browser (`Use a saved Amazon page`), no Amazon request |

Polite by design: one Amazon request at a time, at least 3.5 seconds apart across the whole server, a single retry after a pause on a rate limit, nothing is cached or scraped in bulk.

### What is an estimate and what is published

| Number | Basis | Quality |
|---|---|---|
| Fees (referral, FBA, storage, placement) | Published rate cards, sources and dates in `lib/research/sas/tables/README.md` and the JSON files | Published copies of Amazon's card. Apparel and dangerous-goods cards are not included. Check Seller Central's fee preview before buying stock. |
| USPS postage | Official USPS Ground Advantage commercial CSV, effective 2026-10-04 | Exact for the zone chosen; the zone is an assumption (default 5). |
| Sales from rank | Ecominsights table (September 2026), straight line on a log-log chart between ranks 100 / 1,000 / 10,000 / 100,000 | About 7 in 10 products land within 2x. Other models disagree by 3x or more. **Labelled ESTIMATE everywhere.** |
| Your share | Illustrative weights in `settings.js` (Amazon 4, FBA seller 1, FBM seller 0.25, the Buy Box holder x2) | Not Amazon data. A guide to who gets the sale, not a forecast. |
| eBay sales a month | 5% of Amazon's units unless you type your own from Seller Hub | **Assumption.** There is no free eBay sold feed. |
| eBay price | 90% of the Amazon price (same as the finder) | **Assumption.** |

Every assumption (zone, box cost, prep, inbound shipping, units in one buy, inbound split, thresholds) is in `lib/research/sas/settings.js`, can be changed from the "My numbers" box on the page, and can be set with `SAS_*` environment variables (`SAS_SHIP_FROM_ZIP`, `SAS_USPS_ZONE`, `SAS_PACKAGING_COST`, `SAS_EBAY_SHARE`, `SAS_STOCK_UNITS`).

### When Amazon blocks the server (the PC command)

Amazon often answers cloud addresses with an empty bot-check page. The check then says **"Amazon blocked the search/product page"** and invents nothing. Run it from your PC (home internet usually works):

```
node scripts/sas-lookup.js "silicone spatula set" --cost 8
node scripts/sas-lookup.js B0C1234567 --cost 6.5 --zone 3
node scripts/sas-lookup.js 036000291452 --cost 4
node scripts/sas-lookup.js --photo shelf.jpg --cost 5
node scripts/sas-lookup.js --page saved.html --offers offers.html --cost 5   (pages saved from the browser)
```

It prints the plain-words result and writes `research-output/sas-latest.json` (git-ignored). On `/research` press **Load a PC lookup**, pick that file, then change the cost and press Recalculate: Amazon is not asked again.

### Real eBay numbers (instead of the 90% / 5% guesses)

By default the eBay channel is an **assumption** (sells at 90% of the Amazon price, you get 5% of Amazon's units) and every result says so (an `ASSUMED` tag, a note, and `ebay.summary` in the JSON). Give it real data and the tag flips to `REAL` (or `PART REAL` when only the price or only the sales are real). Order of trust, per number:

1. What you type (sold price, sold a month). Always wins.
2. Sold data you load: an eBay Seller Hub CSV, a table pasted from Seller Hub > Research > Product research (Terapeak), or your own Orders report. The importer finds the columns by name (avg sold price, avg shipping, total sold / quantity, last sold date, title), skips junk rows, and can filter to titles containing a word (`match`). It needs the number of days the search covered (`days`, default 30) to turn "sold" into "sold a month". eBay has no one-click Terapeak CSV, so copy the table or export what you can and load it.
3. Active-listing ASKING prices from the eBay Browse API, only when `EBAY_APP_TOKEN` is set in the server environment (never typed into the page, never returned, stored or logged). These are asking prices, not sold prices, so the result calls them that. The sold-items API (Marketplace Insights) is restricted by eBay and is not used.
4. The 90% / 5% assumption.

Real or typed eBay units are not capped by "my capacity"; assumed Amazon and eBay units are (default 100 a month, `capacity.maxUnitsPerMonth` in settings) so a rank-2 item does not promise 5,000 sales you cannot supply.

Page: "My numbers" > Real eBay numbers (load CSV, paste, days, match, typed price, typed sold a month). PC: `--ebay-csv sold.csv --ebay-days 30 --ebay-match "water beads" --ebay-price 11.50 --ebay-units 20`.

### What real Amazon pages taught the parsers

The parsers were fixed against real product pages (public Internet Archive snapshots, trimmed, `scripts/fixtures/sas/real-*.html`), because Amazon blocks scripted fetches from the server and from home PCs alike (a "Click the button below to continue shopping" page). Nothing here tries to get around that gate. What real pages do:

- The Buy Box price is hidden until a delivery location is set. The check falls back to the "New (N) from $X" line, then the "Frequently bought together" price for this item, and otherwise says **"price not shown"** and asks you to type the price (page field, `--price`, API `overrides.price`). Nothing is invented.
- Details live in expanding tables with repeated labels; some items give only two package measures; weights can be in kg; the seller can be "Amazon Resale" (counts as Amazon).
- A battery warning triggers only on a battery row, not on any page that mentions "lithium" in a title.

If you can save a page from your own browser (Ctrl+S, "Webpage, HTML only") it can be fed in with `--page` or the page's "Use a saved Amazon page" button. The offers-panel address and live search-page parsing are still unverified against live Amazon.

### Phone version (installable app, camera scan)

`/research` installs from the browser menu ("Add to Home screen" / "Install") as **Scout**: its own icon, opens straight to the checker, with a "Scan a barcode" home-screen shortcut (`/research?scan=1`). Files: `public/manifest-research.json`, `public/research-*.png` icons (including a maskable one), per-page manifest choice in `pages/_document.js`. The existing offline service worker (`public/sw.js`) is shared; lookups need the network.

- **Scan barcode**: opens the rear camera in the page. It uses the browser's built-in `BarcodeDetector` (Chrome on Android, Safari 17+) and falls back to the free zxing library everywhere else. A code counts only with a valid check digit and the same number read twice in a row. Frames never leave the phone; only the digits are used. If the camera is refused or there is no https, it says so and offers typing the number.
- **Take photo** opens the phone's camera and sends the picture to the existing photo lookup (barcode first, then the vision step if the server has one). **Choose photo** picks from the gallery.
- Layout: single column under 640px, 44px tap targets, results shown as one card per sales channel instead of a wide table.

Test it in a phone-sized headless Chrome: `npm run build` then `node scripts/e2e-mobile.js` (needs Google Chrome and ffmpeg; feeds a fake camera video of a barcode; 17 checks). It is not part of `npm test`. It cannot prove a real phone's camera or the install prompt.

### Limits

- Photo: the barcode read is local and works when the barcode is in focus (tries four rotations and three sizes). Without a barcode it needs a vision model; if the server has none the page says so and you can type the name. Naming a product from a photo is a guess: check the matched Amazon item.
- Amazon's page layout changes. The parsers were written against the structure of Amazon's public pages and tested on hand-trimmed excerpts (`scripts/fixtures/sas/README.md`). If a live lookup comes back with missing fields, save the page from your browser and send it through `--page` to fix the parser.
- Offers list: Amazon's offers panel often shows only the first few sellers. The count then says "at least" and uses the page's "New (N)" figure; unknown sellers are counted as FBA (the more cautious choice) and marked estimated.
- Brand gating ("approval required") cannot be seen without your Seller Central: the check flags categories that commonly need approval and reuses the VeRO / sell check; open Add a Product in Seller Central to be sure.
- Nothing here posts, buys or lists anything.

Code: `lib/research/sas/` (parsers, `ebayData.js`, `scanLogic.js`, `bsr.js`, `fees.js`, `profit.js`, `alerts.js`, `lookup.js`, `photo.js`), `pages/api/research/sas.js`, `components/SasCheck.js`, `components/BarcodeScanner.js`, `scripts/sas-lookup.js`, tests `scripts/test-sas.js`, phone check `scripts/e2e-mobile.js`.
