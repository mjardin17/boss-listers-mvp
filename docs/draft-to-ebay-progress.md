# Lounge draft to eBay: progress

## DONE

**Step 1: dry run and problem list** (`lib/intake/ebayDraft.ts`)
Turns a draft into the exact eBay request and lists what is wrong in plain words. The request is
only returned when there are no problems.

**Step 2: "See what eBay will show"**
- One button, on approved drafts only, in the Lounge (`components/BatchIntake.js`, on /command and /inventory).
- `GET /api/intake/ebay-preview?id=` needs a login and an approved draft. It only reads from eBay.
- `components/EbayDraftPreview.js` shows title, price, condition, category, item specifics, photos,
  shipping policy, return policy and the problem list.
- Problems now also cover banned words: the counterfeit and knock-off list in `lib/listofa/vero.js`,
  checked against title, description, brand and item specifics.
- Tests: `tests/ebayPreview.test.js` (fake eBay, no network).

**Step 3: Post to eBay**
- One "Post to eBay" button, inside "What eBay will show" on approved drafts. It is off while there are problems.
  It asks first, naming the title, price, category and shipping policy.
- `POST /api/intake/ebay-post { id, check }` -> `lib/intake/ebayPost.ts`. It runs `dryRunEbayDraft` again and
  stops on any problem. `check` is a fingerprint of the exact eBay request the preview showed; if anything
  changed since (price, policy, photo), nothing is posted and the new preview is shown.
- No second listing: overlapping taps share one run, the listing is saved on the draft as
  `ebayListing { id, url, listedAt }`, and the connector looks the SKU up on eBay before creating.
- A listed draft shows "Listed on eBay" with a link instead of the buttons.
- Posting counts as a "publish" for the free trial, like the other eBay posts.
- Tests: `tests/ebayPost.test.js` (fake eBay in memory).

Connector changes made for this (`lib/channels/apiConnectors.js`):
- eBay answers "404, error 25713" for a SKU with no offer yet. That now means "none", not a failed lookup.
  This applies to every path that posts through `createListing`.
- `updateResumedOffer: true` replaces an unpublished offer left by an earlier try before publishing it, so an
  old price can't go live. Only this feature turns it on.

**Shipping policy rule**
- The preview has a dropdown of the policies on the eBay account and "Use this one for all drafts". The choice is
  saved per account in `data/ebay-settings.json` (git-ignored, `lib/ebaySettings.js`).
- Order: saved choice, else the policy eBay marks as default, else the first one eBay returns.
- The preview names the policy, says why it was picked and names the ones not used.
- If the saved policy is gone from eBay, or the file can't be read, that is a problem. It never falls back quietly.
- A policy that charges by weight is a problem, because drafts have no weight. No weight is guessed.
- The older posting paths still use the first policy eBay returns.

**Step 4: sync link** (`lib/intake/ebayStockLink.ts`)
- Right after a post, the draft's stock row (same SKU) gets `ebay_listing_id` and `last_ebay_quantity` 1, and goes from
  `draft` to `active`. It then shows as Listed on /stock, the stock sync counts it, and an eBay sale lowers it. The
  sync's new-listing step sees the id is saved, so it makes no second item. If the row is missing, one is added.
- The count is never raised. A count above 1 comes down to 1 (what eBay has), because the sync holds an item whose
  count differs from eBay's while `ebayWritesEnabled` is false. The old count is written in the draft's log.
- `published` is left alone, so the item is not put on the store.
- If the link fails the listing stays live. The draft says "not in your stock count yet" with the reason and an
  "Add to stock count" button. It calls the same `/api/intake/ebay-post`, which for a listed draft only links.
  Drafts listed in Step 3 show the same button.
- A stock row already tied to another eBay listing is left alone, and the draft says so.
- A listed draft sent back through the Lounge no longer overwrites its stock row.
- The row keeps the price it had. If the price was changed in Buddy after the draft was saved, /stock can show the old
  price until "Sync eBay" is run.

**Other sites**
Nothing in this feature posts to another site or starts a stock sync. Tests check this. Separately, the scheduled
sync (`scripts/inventory-count-sync.js`) can create any new eBay listing on other connected sites while
`channelCreateNewItems` and `whatnotCreateNewItems` are true in `config/inventory-sync.json`. That was there before
this feature and works from eBay's live list, linked or not.

**Step 5, part 1: read-only variation preview**
- Approved, hand-grouped Lounge and saved stock variation drafts can show what eBay will show on `/stock` and through Buddy (`lounge_ebay_preview`). It shows each active option's name, photo, price and quantity, eBay's rules, and plain problems. No posting is implemented here.
- The preview refuses unapproved, automatic and already-listed drafts, mixed brands, and Base Set 2 Charizard 4/130. The solo preview and posting flow are unchanged.
- Details and remaining work: `docs/variations-progress.md`.

## NEXT

**Step 5, part 2: post as one eBay item group with per-option quantities**
- It must refuse drafts that already have `ebayListing`.
- Each choice needs its own stock row tied to the shared listing id, with its own `last_ebay_quantity`.
