# TCGplayer upload file — format notes

Everything BossListers puts in the generated CSV is written down here first, with the
source URL and the date it was read. Anything that could not be confirmed on an official
TCGplayer page is marked **UNVERIFIED** and is not guessed at in the file.

- Researched: 2026-12-23
- Official help center: help.tcgplayer.com
- Joshua's account: new seller, pending approval — not Level 4 yet (see "Who can use the file").

## Which file this is

BossListers generates the CSV that goes into **Seller Portal → Pricing tab →
"Import to Staged"**. That file updates quantity and price for catalog products; it does
not create photo listings and it never moves anything live by itself — Joshua reviews the
staged changes and taps "Move to Live" himself.

Sources:

- Import/export flow, columns, validation: [Importing and Exporting CSVs to Mass Update Prices and Quantities](https://help.tcgplayer.com/hc/en-us/articles/115002358027-Importing-and-Exporting-CSVs-to-Mass-Update-Prices-and-Quantities) (read 2026-12-23; change log "4/4/26 - Added more information on staged inventory").
- Pricing tab tools, export filters: [Using Our Pricing Tools](https://help.tcgplayer.com/hc/en-us/articles/115002353707-Using-Our-Pricing-Tools) (read 2026-12-23).
- Adding one product by hand (all sellers): [How do I list individual products?](https://help.tcgplayer.com/hc/en-us/articles/201574827-How-do-I-list-individual-products) (read 2026-12-23).
- Adding in bulk from the app: [How to Import Lists of Cards from the TCGplayer Mobile App to Inventory](https://help.tcgplayer.com/hc/en-us/articles/17474327281303) (read 2026-12-23).

Note on the phrase "Add Data": no official help article with that name was found on
help.tcgplayer.com on 2026-12-23. The official equivalents are the flows linked above
(Inventory tab → search → Add; Pricing tab CSV import; Scan & Identify batches).

## Who can use the file

- The Pricing tab and its CSV import are a **Level 4 Seller** feature — "If you're a Level 4
  Seller, you can easily import and export your pricing data within the Pricing tab"
  (article 115002358027); "When you reach Level 4 … you will also gain access to the Pricing
  tab in the Seller Portal, allowing you to list inventory in bulk via CSV imports"
  (seller.tcgplayer.com blog, [How to Sell Pokémon Cards on TCGplayer](https://seller.tcgplayer.com/blog/how-to-sell-pok%C3%A9mon-cards-on-tcgplayer), read 2026-12-23).
- Until Joshua reaches Level 4, the file cannot be imported yet. He lists through the
  Inventory tab by hand (official flow, article 201574827) and the BossListers file waits.
- **UNVERIFIED:** whether any CSV import path exists for Level 1–3 sellers. Not assumed.

## Columns (official glossary)

From article 115002358027, "CSV Headings Glossary". BossListers writes these headers in
this order:

| # | Header | Kind | What TCGplayer says it is |
|---|--------|------|---------------------------|
| 1 | `TCGplayer ID` | reference | "an SKU number used by TCGplayer to match up the item to our product listing site" |
| 2 | `Product Line` | reference | the game / type of item |
| 3 | `Set Name` | reference | the set within the product line |
| 4 | `Product Name` | reference | the product itself |
| 5 | `Title` | reference | custom title "(if the product is a listing with photo)" — blank for standard rows |
| 6 | `Number` | reference | the item's number |
| 7 | `Rarity` | reference | the rarity of the item |
| 8 | `Condition` | reference | "Near Mint, Lightly Played, Moderately Played, and the same for foils" |
| 9 | `TCG Market Price` | reference | current market value on TCGplayer.com |
| 10 | `TCG Direct Low` | reference | lowest TCGplayer Direct price for that listing |
| 11 | `TCG Low w/ Shipping` | reference | low price incl. shipping for that product/set/condition |
| 12 | `TCG Low Price` | reference | low price for that product/set/condition ("should a price not exist, it will be set to N/A") |
| 13 | `Total Quantity` | reference | current inventory quantity on TCGplayer |
| 14 | `Pending Quantity` | reference | quantity in Direct/processing statuses |
| 15 | `Photo URL` | reference | photo link "(if the product is a listing with photo)" — blank here |
| 16 | `Add to Quantity` | **editable** | integer delta: positive adds, 0 changes nothing, negative subtracts; total quantity never goes below 0 |
| 17 | `TCG Marketplace Price` | **editable** | required, must be `0.01` or greater, excludes shipping/handling |

Optional Pro-only columns (NOT written by default): `My Store Reserve Quantity`,
`My Store Price` — "only available when the My Store Channel is enabled" (article
115002358027). Third-party upload guides report that a standard (non-Pro) account rejects
a CSV that contains these columns as invalid headers
([SortSwift: Why does TCGplayer say 'invalid headers'](https://sortswift.com/docs/integrations/why-does-tcgplayer-say-invalid-headers-when-i-upload-my-deduction-csv), read 2026-12-23) — consistent with the official wording that the fields appear only
when the channel is enabled. Joshua does not have the My Store channel, so BossListers
leaves both columns out.

**UNVERIFIED — exact header spelling and column order.** TCGplayer's glossary gives the
names above, but does not publish a header row. A widely used third-party description of
the same export lists 16 columns and uses `TCG Low Price With Shipping` instead of
`TCG Low w/ Shipping`, and omits `Pending Quantity`
([The Expected Value upload instructions](https://theexpectedvalue.com/commander-ev/upload-instructions), read 2026-12-23).
TCGplayer's own advice for header trouble is to start from a fresh export and keep its
headers intact. Therefore: **the first time, upload a 1–2 row test file**; if the portal
reports "headers not valid", download a fresh `Export From Live`/`Export Filtered CSV`,
copy its exact header row over ours (same columns, same order), and re-check.

**UNVERIFIED — `Product Line` labels.** The official glossary describes the column but
does not publish the exact labels. BossListers writes `Pokemon`, `Magic`, `Yu-Gi-Oh!`,
`One Piece`, `Lorcana` (the names TCGplayer's catalog and search use). If the portal
rejects a label, copy the exact spelling from a fresh TCGplayer export.

## Condition values

- Confirmed allowed marketplace conditions: **Near Mint, Lightly Played, Moderately Played,
  Heavily Played, Damaged**. "Mint or Gem Mint cards are not sold on TCGplayer."
  ([Card Conditioning Overview](https://help.tcgplayer.com/hc/en-us/articles/221430307-Card-Conditioning-Overview), read 2026-12-23).
- The CSV glossary adds "and the same for foils" — foil versions are judged by the same
  criteria (same article). **UNVERIFIED:** the exact foil condition strings TCGplayer's CSV
  expects (e.g. whether it is `Near Mint Foil` or condition+printing kept in separate
  fields). BossListers writes the five plain condition names only; the printing/variant is
  carried by the row's `TCGplayer ID` (the SKU), which already encodes it.
- Graded cards (PSA/BGS/…): "Use of Listings with Photos is required for selling graded
  cards" ([Listings with Photos Policies](https://help.tcgplayer.com/hc/en-us/articles/360000111167-Listings-with-Photos-Policies), read 2026-12-23) — so graded cards are NOT written into this pricing CSV; they go to
  the manual-match list with that reason.
- BossListers condition input → TCGplayer: only an exact (case-insensitive) match to one of
  the five names, or the standard abbreviations NM/LP/MP/HP/DMG, is accepted. Anything else
  (blank, "Raw", "PSA 9", a grade the mapper does not know) stays blank in review and
  Joshua picks the condition himself. It is never guessed.

## Printing values

- Printing is one of the CSV export filters (Using Our Pricing Tools, article 115002353707).
- The values that appear in TCGplayer's own data mirror (TCGCSV, tcgcsv.com/docs, read
  2026-12-23) are: `Normal`, `Holofoil`, `Reverse Holofoil`, `1st Edition`, `Unlimited`,
  `1st Edition Holofoil`, `Unlimited Holofoil` (and `Foil` appears for Magic in
  TCGplayer search URLs).
- **UNVERIFIED:** an official help page that enumerates the full printing list. BossListers
  does not write a Printing column (the official glossary has none) — the SKU on the row
  carries the printing. Where BossListers fills `TCGplayer ID` from the catalog product ID
  instead of a SKU, the row is flagged in review (see below).

## Language values

- The export filter set includes Language (Using Our Pricing Tools).
- Non-English cards: the full language name must appear in the title and description —
  "Japanese instead of JPN, Italian instead of ITA"
  ([Tips for Listings with Photos](https://help.tcgplayer.com/hc/en-us/articles/360000111227-Tips-for-Listings-with-Photos), read 2026-12-23).
- Japanese/Korean/Chinese Pokémon go under the **Pokemon Japan** product line; other
  non-English cards use Listings with Photos (Listings with Photos Policies).
- **UNVERIFIED:** the complete language enum. The official glossary has no Language column
  in the CSV — language lives in the SKU. BossListers does not write language values it
  cannot confirm; non-English cards are sent to the manual-match list.

## Quantity rules

- `Add to Quantity` is a **delta**, not a total: "A positive number will add that amount to
  your quantity. A 0 will result in no changes. … the minimum your quantity can be is 0"
  (article 115002358027).
- BossListers therefore writes: `BossListers quantity − quantity TCGplayer already shows`
  when a previous TCGplayer export told us the current number, otherwise the BossListers
  quantity itself (from 0). The review screen shows the arithmetic in plain words.
- Any integer; whole numbers only. A row with quantity 0 is allowed (price-only change) and
  is labelled as such.

## Price rules

- `TCG Marketplace Price` is required on every imported row and must be ≥ `0.01`; it does
  not include shipping/handling (article 115002358027).
- BossListers' suggested price comes only from the price consensus layer
  (lib/priceConsensus.js) with confidence **Medium or High**. Confidence Low or no price at
  all → the price cell is left blank in review and the row is flagged; blank-price rows are
  **left out of the downloaded CSV** (they would fail TCGplayer's required-price
  validation) and counted on screen.
- Suggested prices are labelled as suggestions — Joshua edits them before downloading.
- Price sanity flag: when the TCGplayer market price (TCGCSV mirror) and our consensus
  differ by more than **30%**, the row gets a warning with both numbers. (Same 30% spread
  threshold the consensus layer uses to call its sources disagreeing.)

## Photos (Listings with Photos) — not part of this CSV

Confirmed on official pages (read 2026-12-23):

- Photos are added in the Seller Portal UI ("Add Listing with Photo" popup), one listing at
  a time — Inventory tab (all sellers) or Pricing tab (Level 4):
  [How to Add Listings with Photos](https://help.tcgplayer.com/hc/en-us/articles/360000121068-How-to-Add-Listings-with-Photos).
- Up to **5 photos**: 1 main + 4 additional. Format **.jpg** (and variants of that
  extension), **no smaller than 750px wide**, **no larger than 15MB**
  ([Tips for Listings with Photos](https://help.tcgplayer.com/hc/en-us/articles/360000111227-Tips-for-Listings-with-Photos)).
- At least one photo of the actual item; front and back suggested; no stock photos, no
  marketing text/logos/borders on the image ([Listings with Photos Policies](https://help.tcgplayer.com/hc/en-us/articles/360000111167-Listings-with-Photos-Policies)).
- Title ≤ **255 characters**; description ≤ **5,000 characters**, required, must state name,
  set, condition, quantity, full language name, and any damage/modifications (same sources).
- Required for graded cards, signed cards, and most non-English cards (same policy page).
- The CSV import cannot create a photo listing; `Photo URL` in the pricing CSV is
  reference-only. BossListers leaves it blank and does not pretend to upload photos.

## Import validation flow (what Joshua will see)

From article 115002358027 (read 2026-12-23):

1. Pricing tab → **Import to Staged** → choose file → Continue.
2. The portal validates: CSV headers → all records → duplicates → row values.
3. **Duplicate `TCGplayer ID` values are not allowed in one file.** BossListers builds one
   row per SKU/product (quantities combined) so this cannot happen.
4. If everything passes: **Save Updates** → changes land in **Staged Inventory**.
5. Then **Cancel & View Staged Inventory** (look, change nothing) or **Move to Live**
   (Joshua's tap — BossListers never does this).
6. Errors can be downloaded as a CSV, edited, or fixed in the portal's Fix Errors screen.
7. The Pricing tab also shows an import summary for the past 30 days.

Check staged inventory first: "Staged Inventory may include items added back to inventory
using the 'Adjust Inventory' feature during the refund process" (same article).

Export filters available: Category, Set Name, Condition, Language, Printing (Using Our
Pricing Tools). Exports include products with a price even when quantity is 0 (article
115002358027) — a zero-quantity row is not live stock.

## Catalog matching (how rows get their TCGplayer ID)

- BossListers matches through the free public catalog mirror **TCGCSV**
  (`https://tcgcsv.com/tcgplayer/{categoryId}/{groupId}/products` and `/prices`,
  tcgcsv.com/docs, read 2026-12-23): groups → products → prices, joined by `productId`
  + `subTypeName` (the printing). No API key. Category IDs: Magic 1, Yu-Gi-Oh! 2,
  Pokémon 3, One Piece 68, Lorcana 71.
- A match is accepted only when the catalog's own name and number agree exactly with the
  card (lib/cardValue/match.js — the same matcher the price sources use). One product +
  one finish = matched; several finishes = "needs a manual match" with the choices listed;
  no agreement = "needs a manual match". **No row is ever guessed.**
- `TCGplayer ID` on the generated row:
  1. If Joshua's own TCGplayer export (read-back, step "Import TCGplayer export") has
     already shown the real SKU for this product+condition+printing → that SKU.
  2. Otherwise the catalog **product ID** — **UNVERIFIED** that the portal accepts a
     product ID where its glossary says "SKU number". Flagged on screen for every such row:
     upload 1–2 test rows first. (Sources conflict: TCGplayer's glossary says SKU;
     third-party tools insist "a catalog product ID is not a SKU ID".)
- Rows with no catalog match never reach the CSV; they appear under "needs a manual match".

## What the file never contains

- The Base Set 2 Charizard 4/130 — blocked by the repo-wide listing guard
  (lib/listingGuards.js); it is excluded before any row is built, counted only as
  "blocked by a listing guard" with no name shown.
- Invented prices, invented SKUs, invented columns.
- Photos, titles, or descriptions (Listings with Photos are made in the portal).
- Pro/My Store columns (Joshua's account does not have that channel).
- Graded cards (they require Listings with Photos).
- Any automatic upload — the file only downloads; Joshua uploads it.
