// Web lookup and sold prices for outside apps such as HomeCount.
// Uses ClearCrawl on this PC first, then Firecrawl cloud as backup (lib/firecrawlLookup.js).
// Callers must send the shared key in the x-sync-key header (HOMECOUNT_SYNC_KEY in .env.local).
const crypto = require("node:crypto");
const { searchItem, soldPrices } = require("../../../lib/firecrawlLookup");

function keyMatches(given, expected) {
  if (!given || !expected) return false;
  const a = Buffer.from(String(given));
  const b = Buffer.from(String(expected));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export default async function handler(req, res) {
  if (req.method !== "GET") return res.status(405).json({ success: false, error: "Use GET" });
  const expected = process.env.HOMECOUNT_SYNC_KEY;
  if (!expected) return res.status(503).json({ success: false, error: "Sync key not set on server" });
  if (!keyMatches(req.headers["x-sync-key"], expected)) {
    return res.status(401).json({ success: false, error: "Wrong sync key" });
  }
  const q = String(req.query.q || "").trim().slice(0, 200);
  if (q.length < 2) return res.status(400).json({ success: false, error: "Add an item name or barcode" });

  const [results, sold] = await Promise.all([searchItem(q), soldPrices(q)]);
  return res.status(200).json({ success: true, data: { query: q, sold, results } });
}
