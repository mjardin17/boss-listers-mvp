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

**Shipping policy rule**
- The app has nowhere that saves a chosen shipping policy today, so the preview always uses the default.
  If a setting is added, `resolvePolicies` in `lib/ebayPublishInputs.js` is where it must win over the default.
- Default = the policy eBay marks as default, else the first one eBay returns (eBay has retired the mark).
- The preview names the policy, says why it was picked and names the ones not used.
- A policy that charges by weight is shown with a note and counts as a problem. No weight is guessed.
- The older posting paths still use the first policy. Only this feature passes `useDefaultShipping`.

**Other sites**
Nothing in this feature posts to another site or calls stock sync. A test checks this.

## NEXT

**Step 3: Post to eBay**
- ONE "Post to eBay" button, approved drafts only, with a clear confirm.
- Run `dryRunEbayDraft` again at post time and stop on any problem. Post that exact payload, with the
  same policies the preview showed.
- Go through `EbayConnector`. A second tap must not make a second listing.
- eBay only: no other site, and no call to stock sync.

Later: Step 4 sync link, Step 5 variation listings.
