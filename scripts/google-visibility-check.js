#!/usr/bin/env node
// Checks how Josh's live listings show up on Google (Search and Images), the way a shopper sees them.
//   node scripts/google-visibility-check.js            checks up to 10 listings (never-checked first)
//   node scripts/google-visibility-check.js --limit 10
// Runs every 3 hours from the Windows task "BossListers Google Check". Read-only: no listing is changed.
// Results go to data/google-visibility.json (read by /google-visibility); one line per run goes to
// logs/google-visibility.log.
const { loadEnvConfig } = require("@next/env");
const fs = require("fs");
const path = require("path");
const gv = require("../lib/googleVisibility");

const OUT_FILE = path.join(process.cwd(), "data", "google-visibility.json");
const LOG_FILE = path.join(process.cwd(), "logs", "google-visibility.log");
const PAUSE_MS = 20000; // Google says "too many requests" if searches come faster

function readPrevious() {
  try { return JSON.parse(fs.readFileSync(OUT_FILE, "utf8")); } catch { return { results: [] }; }
}

async function liveEbayListings(tenantId) {
  const { EbayInventoryFetcher } = require("../lib/ebayInventoryFetcher");
  const rows = await new EbayInventoryFetcher().fetchAllListings(tenantId, {});
  return rows
    .filter((r) => r.ebayListingId && (r.quantity == null || Number(r.quantity) > 0))
    .map((r) => ({
      site: "ebay",
      listingId: String(r.ebayListingId),
      title: r.title,
      price: r.price ?? null,
      imageUrl: r.imageUrl || null,
      url: `https://www.ebay.com/itm/${r.ebayListingId}`,
    }));
}

async function main() {
  loadEnvConfig(process.cwd());
  const i = process.argv.indexOf("--limit");
  const limit = i >= 0 ? Number(process.argv[i + 1]) || 10 : 10;
  const tenantId = process.env.PLATFORM_OWNER_TENANT_ID;
  if (!tenantId) throw new Error("PLATFORM_OWNER_TENANT_ID is not set in .env.local");

  const listings = await liveEbayListings(tenantId);
  const previous = readPrevious();
  const batch = gv.pickBatch(listings, previous.results, limit);
  const fresh = [];
  for (const l of batch) {
    const row = await gv.checkListing(l, { searxUrl: process.env.SEARXNG_URL });
    // When Google blocks us, stop and keep the old result; the next run picks this item up first.
    if (row.google.web.error && row.google.images.error) break;
    fresh.push(row);
    await new Promise((r) => setTimeout(r, PAUSE_MS));
  }
  const liveKeys = new Set(listings.map((l) => `ebay:${l.listingId}`));
  const results = gv.mergeResults(previous.results, fresh, liveKeys);
  const out = {
    updatedAt: new Date().toISOString(),
    liveListings: listings.length,
    checkedThisRun: fresh.length,
    sites: { ebay: "checked", etsy: "not yet", tiktok: "not yet", whatnot: "not yet", depop: "not yet" },
    summary: gv.summarize(results),
    results,
  };
  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.writeFileSync(OUT_FILE, JSON.stringify(out, null, 2));
  const s = gv.summarize(fresh);
  const line = `${out.updatedAt} checked ${fresh.length}/${listings.length} live eBay listings: ${s.inSearch} in Search, ${s.inImages} in Images, ${s.missing} missing, ${s.priceWrong} price wrong, ${s.errors} not checkable`;
  fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
  fs.appendFileSync(LOG_FILE, line + "\n");
  process.stdout.write(line + "\n");
}

main().catch((err) => {
  fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
  fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} FAILED: ${err.message}\n`);
  process.stderr.write(`Google check failed: ${err.message}\n`);
  process.exit(1);
});
