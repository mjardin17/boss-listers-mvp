// pages/api/lots/preview
// POST { lotId, description?, condition?, categoryId? }
// -> dry-run preview of ONE private lot draft through the existing eBay group-listing
//    dry-run path (lib/channels/ebayGroupListing.js: validateGroup + previewGroupPost).
// Nothing is posted, listed or synced; the members' stock is only READ (tenant-scoped).
// The raw eBay payload is never returned — the card shows plain words only.
// Live posting stays behind the existing create-listing route and its live gates,
// plus Josh's Approve. This route never calls the live path.

import { findBlockedListing } from "../../../lib/listingGuards";
import { requireSession } from "../../../lib/requireSession";
import { getStockItem } from "../../../lib/supabaseInventory";
import { dryRunLot } from "../../../lib/lotsPreview";
import lots from "../../../lib/lots";

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return;

  const lotId = String(req.body?.lotId || "").trim();
  if (!/^lot-[a-z0-9-]+$/i.test(lotId)) {
    return res.status(400).json({ ok: false, error: "Give me the lot id (lot-...)." });
  }
  const lot = lots.getLot(session.tenantId, lotId);
  if (!lot) return res.status(404).json({ ok: false, error: "Lot not found." });

  const membersBySku = new Map();
  for (const sku of lot.memberSkus) {
    const row = await getStockItem(session.tenantId, sku).catch(() => null);
    if (!row) return res.status(404).json({ ok: false, error: `${sku} is not in your inventory.` });
    if (findBlockedListing(row)) {
      return res.status(403).json({ ok: false, error: "This item can't be listed or posted from Boss Listers." });
    }
    membersBySku.set(sku, row);
  }

  const out = dryRunLot({
    lot,
    membersBySku,
    description: req.body?.description,
    condition: req.body?.condition,
    categoryId: req.body?.categoryId,
  });
  if (!out.ok) {
    return res.status(422).json({ ok: false, errors: out.errors, error: out.errors.join("; ") });
  }
  return res.status(200).json({
    ok: true,
    lot: out.lot,
    members: out.members,
    photoOrder: out.photoOrder,
    wouldEnd: out.wouldEnd,
    baselines: out.baselines,
    readyForLive: out.readyForLive,
    missing: out.missing,
    note: out.note,
    description: out.descriptionUsed,
    condition: out.conditionUsed,
    categoryId: out.categoryUsed,
  });
}
