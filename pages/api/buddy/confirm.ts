// pages/api/buddy/confirm.ts
// POST { action } -> runs ONE confirmed action the buddy proposed.
// Everything is re-checked against the real item here; nothing the browser
// sends is trusted. Live posting goes through the one poster
// (lib/multiPlatformPoster.js) with the standard live confirmation.

import type { NextApiRequest, NextApiResponse } from "next";
import { normalizePlatforms } from "../../../lib/buddy/tools";

const { requireSession } = require("../../../lib/requireSession");
const { getStockItem, updateStockItem } = require("../../../lib/supabaseInventory");
const { editableFields } = require("../../../lib/stockList");
const { MultiPlatformPoster } = require("../../../lib/multiPlatformPoster");
const { postSavedProduct } = require("../../../lib/postSavedProduct");
const { LIVE_CONFIRM } = require("../../../lib/liveConfirm");

const SKU_RULE = /^[A-Za-z0-9._-]{1,80}$/;
const poster = new MultiPlatformPoster();

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return;
  const action = req.body?.action;
  const sku = String(action?.sku || "");
  if (!action || !SKU_RULE.test(sku)) return res.status(400).json({ ok: false, error: "Nothing to confirm." });

  try {
    const item = await getStockItem(session.tenantId, sku);
    if (!item) return res.status(404).json({ ok: false, error: "Item not found." });

    if (action.type === "set_price") {
      const edit = editableFields(item, { price: action.to });
      if (!edit.ok) return res.status(400).json({ ok: false, error: edit.error });
      const updated = await updateStockItem(session.tenantId, sku, edit.changes, item.updated_at);
      if (!updated) return res.status(409).json({ ok: false, error: "That item changed while you were deciding. Ask me again." });
      return res.status(200).json({ ok: true, message: `Price is now $${Number(updated.price).toFixed(2)}.` });
    }

    if (action.type === "post_listing") {
      const platforms = normalizePlatforms(action.platforms);
      if (!platforms.length) return res.status(400).json({ ok: false, error: "Pick at least one site." });
      const { status, json } = await postSavedProduct({
        tenantId: session.tenantId,
        body: { productSKU: sku, platforms, confirmLive: LIVE_CONFIRM },
        poster,
        loadProduct: async () => item,
      });
      const results = json.results || {};
      const lines = Object.entries(results).map(([p, r]: [string, any]) => `${p}: ${r?.success ? "live" : r?.error || "did not post"}`);
      return res.status(status).json({ ...json, message: lines.join("; ") || json.error });
    }
    return res.status(400).json({ ok: false, error: "I don't know that action." });
  } catch (error: unknown) {
    return res.status(500).json({ ok: false, error: "That did not go through. Nothing was changed." });
  }
}
