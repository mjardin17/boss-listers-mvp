// lib/intake/ebayPost.ts
// Posts ONE approved Lounge draft to eBay, and only to eBay, then ties its stock row to the listing.
// Nothing here talks to another site or starts a stock sync.
//
// Why a second tap can't make a second listing:
//   1. taps that overlap share one run (inFlight)
//   2. the listing id is saved on the draft, and a draft that has one is never posted again
//   3. EbayConnector looks the SKU up on eBay before creating anything, so even if step 2 was lost
//      (a crash, a timeout) the live listing is found and used

import { getItem, updateItem, withLog, type IntakeItem } from "./store";
import { listGroupDrafts } from "./groupDrafts";
import { linkDraftToStock } from "./ebayStockLink";
import { dryRunEbayDraft, previewOf, type EbayReads, type EbaySend } from "./ebayDraft";

const { EbayConnector } = require("../channels/apiConnectors");

type Posted = { published?: boolean; listingId?: string; url?: string };
export type EbayPoster = { reads?: EbayReads; create?: (send: EbaySend, tenantId: string) => Promise<Posted> };
export type PostResult = {
  status: number;
  /** True only when this call put a new listing on eBay. */
  posted?: boolean;
  body: { ok: boolean; error?: string; item?: IntakeItem; preview?: ReturnType<typeof previewOf> };
};

const createOnEbay = (send: EbaySend, tenantId: string): Promise<Posted> =>
  new EbayConnector().createListing(send.product, send.policies, { dryRun: false, confirm: "PUBLISH_LIVE", tenantId, updateResumedOffer: true });

/** What went wrong, in eBay's own words when it gave some. */
function plainFailure(err: any): string {
  const said = (err?.ebayBody?.errors || []).map((e: any) => String(e?.longMessage || e?.message || "").trim()).filter(Boolean);
  if (said.length && Number(err.statusCode) < 500) return `eBay did not take it: ${[...new Set(said)].join(" ").slice(0, 400)}`;
  return "eBay did not give a clear answer, so this may or may not be listed. Tap Post to eBay again: it checks eBay first and won't list it twice.";
}

/** The listing is live whatever happens here, so a failure is kept on the draft and never thrown. */
async function link(tenantId: string, item: IntakeItem): Promise<IntakeItem> {
  let result: { inStock: boolean; stockError: string | null };
  let note: string;
  try {
    note = await linkDraftToStock(tenantId, item);
    result = { inStock: true, stockError: null };
  } catch (err: any) {
    console.error("[intake/ebay-post] stock link", err?.message);
    result = { inStock: false, stockError: String(err?.message || "unknown problem").slice(0, 200) };
    note = `Live on eBay, but not in the stock count: ${result.stockError}`;
  }
  const ebayListing = { ...item.ebayListing!, ...result };
  return updateItem(tenantId, item.id, (cur) => ({ ebayListing, log: withLog(cur, "Stock", note) })) || { ...item, ebayListing };
}

async function post(tenantId: string, id: string, check: string, client: EbayPoster): Promise<PostResult> {
  const item = getItem(tenantId, id);
  if (!item) return { status: 404, body: { ok: false, error: "No such draft." } };
  // Already live: never posted again. If its stock row is not tied yet, this is the "try again".
  if (item.ebayListing) return { status: 200, body: { ok: true, item: item.ebayListing.inStock ? item : await link(tenantId, item) } };
  if (listGroupDrafts(tenantId).some((g) => g.ebayListing?.id && !g.ebayListing.endedAt && g.variations.some((v) => v.itemId === id && !v.splitToSolo))) return { status: 409, body: { ok: false, error: "This draft is already an option on a live eBay variation listing. Nothing else was posted." } };
  if (item.status !== "approved") return { status: 409, body: { ok: false, error: "Approve this draft first." } };

  const dry = await dryRunEbayDraft(item, client.reads);
  const preview = previewOf(dry);
  if (!dry.send) return { status: 409, body: { ok: false, error: "Not posted. Fix the problems listed first.", preview } };
  if (preview.check !== check) return { status: 409, body: { ok: false, error: "Not posted. Something changed since you looked. Check it again, then post.", preview } };

  let made: Posted;
  try {
    made = await (client.create || createOnEbay)(dry.send, tenantId);
  } catch (err: any) {
    console.error("[intake/ebay-post]", err?.code || "error", err?.step || "");
    return { status: 502, body: { ok: false, error: plainFailure(err) } };
  }
  if (!made?.published || !made.listingId) return { status: 502, body: { ok: false, error: plainFailure(null) } };

  const listing = { id: String(made.listingId), url: made.url || `https://www.ebay.com/itm/${made.listingId}`, listedAt: new Date().toISOString() };
  const saved = updateItem(tenantId, id, (cur) => ({ ebayListing: listing, log: withLog(cur, "Josh", `Listed on eBay: ${listing.id}`) }));
  return { status: 200, posted: true, body: { ok: true, item: await link(tenantId, saved || { ...item, ebayListing: listing }) } };
}

const inFlight = new Map<string, Promise<PostResult>>();

/** `check` is the one that came with the preview Joshua confirmed; any difference stops the post. */
export function postDraftToEbay(tenantId: string, id: string, check: string, client: EbayPoster = {}): Promise<PostResult> {
  const key = JSON.stringify([tenantId, id]);
  const running = inFlight.get(key);
  if (running) return running.then((r) => ({ ...r, posted: false }));
  const run = post(tenantId, id, check, client).finally(() => inFlight.delete(key));
  inFlight.set(key, run);
  return run;
}
