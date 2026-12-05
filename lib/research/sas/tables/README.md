# Seller tables (read this before trusting a number)

These JSON files are the numbers behind the Amazon sourcing tool on /research.
Every one is a **published copy**, with the source and the date it was read in the file itself.
Amazon's own rate card sits behind the Seller Central sign-in, so check your Seller Central
**fee preview** before you buy stock. Nothing here is a promise.

Why the folder is not called `data`: the repo's .gitignore has a bare `data` rule.

| File | What | Source (read 2026-12-05) | Effective |
|---|---|---|---|
| `bsr-sales.json` | Monthly units at four ranks (100 / 1,000 / 10,000 / 100,000) for 22 US categories. Between ranks the tool draws a straight line on a log-log chart. | Ecominsights Amazon Sales Estimator, September 2026 data: https://ecominsights.io/amazon-sales-estimator/ | Sept 2026 |
| `referral-fees.json` | Amazon referral fee by fee category (percent, price bands, minimums, closing fee for media). | https://sell.amazon.com/pricing , cross-checked with https://veramargin.com/guides/amazon-referral-fees | 2026 |
| `fba-fees.json` | FBA fulfillment fee by size tier, weight and price band; holiday peak add-ons; 3.5% surcharge; storage per cubic foot; inbound placement fee. | https://countfees.com/fba-fees/ , https://marginely.com/amazon-fba-peak-fees-2026/ , https://www.sellerutility.com/resources/amazon-fba-fees-2026 (copies of Amazon's card) | 2026-01-15, peak 10-15 to 01-14 |
| `usps-ground-advantage.json` | USPS Ground Advantage commercial price by weight and zone (1 to 9). Used for FBM and eBay postage from New Bedford MA. | Official USPS CSV: https://www.usps.com/business/prices/2026/s-ground-advantage-com.csv | 2026-10-04 |

## How good are they

- **BSR to sales is an estimate.** The source says about 7 in 10 products land within 2x of the curve and 44% within 1.5x. Other published models disagree with each other by 3x or more at the same rank. The tool shows a range (x0.63 to x1.76) and says "estimate" everywhere. Anchors the source marked with `*` were extrapolated by the source and are flagged "rough". Ranks outside 100 to 100,000 are extrapolated by the tool and flagged rough.
- **Amazon's "X+ bought in past month" badge** is a hard floor when it is higher than the table.
- **Fees** follow the printed card. Apparel and dangerous goods have different cards that are NOT included. Aged-inventory (181+ days) and storage-utilization surcharges are flagged, not priced.
- **Share of sales** uses illustrative weights (see `share.js`): not Amazon data.

## Updating

Amazon changes fees every year (usually January) and USPS changes prices a few times a year.
Edit the JSON, change `effective` and `fetchedAt`, and run `npm test` (a test checks the first rows of each card and that sources are present).
