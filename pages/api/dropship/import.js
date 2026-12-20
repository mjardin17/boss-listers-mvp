// pages/api/dropship/import.js
// One URL or a list of URLs/ids. Each one is fetched and saved as a DRAFT.
// The sell price is left unset. Nothing is published or ordered.

const { requireOwnerSession } = require("../../../lib/requireSession");
const { parseSupplierLines } = require("../../../lib/dropship/refs");
const { loadSupplierOffer } = require("../../../lib/dropship/load");
const { recallFind } = require("../../../lib/dropship/recent");
const { buildDropshipDraft } = require("../../../lib/dropship/draft");
const { saveDropshipDraft } = require("../../../lib/dropship/save");

const MAX_LINES = 20;

function linesFrom(body) {
  if (!body || typeof body !== "object") return "";
  if (typeof body.lines === "string") return body.lines;
  if (Array.isArray(body.items)) return body.items.map((item) => (typeof item === "string" ? item : "")).join("\n");
  if (typeof body.url === "string") return body.url;
  return "";
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireOwnerSession(req, res);
  if (!session) return;
  const body = req.body || {};
  if (body.publish || body.list || body.status === "active" || body.placeOrder) {
    return res.status(400).json({ ok: false, error: "Outpost Dropship only saves drafts. Nothing was published or ordered." });
  }
  const refs = parseSupplierLines(linesFrom(body)).slice(0, MAX_LINES);
  if (!refs.length) return res.status(400).json({ ok: false, error: "Paste one or more supplier URLs or ids." });

  const results = [];
  for (const ref of refs) {
    if (!ref.ok) {
      results.push({ ok: false, input: ref.input || "", error: ref.error });
      continue;
    }
    try {
      const loaded = await loadSupplierOffer(ref, { env: process.env });
      const recalled = loaded.ok ? null : recallFind(ref);
      if (!loaded.ok && !recalled) {
        results.push({ ok: false, input: ref.input, supplier: ref.supplier, status: loaded.status || "failed", error: loaded.reason || "The supplier product could not be read" });
        continue;
      }
      const made = buildDropshipDraft(loaded.ok ? loaded.offer : recalled, { tenantId: session.tenantId, now: Date.now() });
      if (!made.ok) {
        results.push({ ok: false, input: ref.input, error: made.error });
        continue;
      }
      const row = made.row;
      if (row.status !== "draft" || row.quantity !== 0 || row.price !== 0 || row.published !== false) {
        results.push({ ok: false, input: ref.input, error: "Refused to save a row that is not an unpriced draft." });
        continue;
      }
      const saved = await saveDropshipDraft(row);
      const stored = saved.saved || row;
      results.push({
        ok: true,
        input: ref.input,
        sku: stored.sku,
        title: stored.title,
        status: stored.status,
        price: stored.price,
        quantity: stored.quantity,
        supplierPrice: row.supplier_price,
        migrationRequired: saved.migrationRequired,
        note: [
          saved.migrationRequired
            ? "Saved as a draft. Apply supabase/migrations/202612080001_outpost_dropship.sql so the supplier columns are stored on their own. The supplier URL and price are in the description until then."
            : "Saved as a draft. The sell price was not set. Nothing was listed or ordered.",
          recalled ? `The item page could not be read (${loaded.reason}). The name and price are the ones this server read on the search page.` : "",
        ].filter(Boolean).join(" "),
      });
    } catch (err) {
      console.error("[dropship/import]", err.message);
      results.push({ ok: false, input: ref.input, error: err.statusCode === 503 ? err.message : "That draft could not be saved right now" });
    }
  }
  const savedCount = results.filter((row) => row.ok).length;
  return res.status(savedCount ? 201 : 422).json({
    ok: savedCount > 0,
    saved: savedCount,
    results,
    publishes: false,
    placesOrder: false,
  });
}
