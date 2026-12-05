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
