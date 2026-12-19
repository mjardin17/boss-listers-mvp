// POST /api/channels/whatnot/create-listing { sku, confirm: "CREATE_WHATNOT_DRAFT" }
// Loads the tenant's own inventory record and creates a Whatnot product draft.
// This route has no publish/live mode and never adds the product to a show.
const { requireSession } = require("../../../../lib/requireSession");
const { rest } = require("../../../../lib/supabaseRest");
const { assertListable } = require("../../../../lib/listingGuards");
const { WhatnotConnector } = require("../../../../lib/channels/WhatnotConnector");

function escapeFilter(value) { return encodeURIComponent(String(value)); }

export default async function handler(req, res) {
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  const session = await requireSession(req, res);
  if (!session) return;
  if (session.role !== "owner") return res.status(403).json({ ok: false, error: "Only the workspace owner can create a Whatnot draft." });

  const sku = String(req.body?.sku || "").trim();
  if (!sku || sku.length > 150) return res.status(400).json({ ok: false, error: "Enter a valid inventory SKU." });
  if (req.body?.confirm !== "CREATE_WHATNOT_DRAFT") return res.status(400).json({ ok: false, error: "Confirm explicitly to create a Whatnot product draft." });

  try {
    const rows = await rest(process.env, "GET", `/products?select=id,sku,title,description,price,quantity,image_url,condition,created_at,updated_at&tenant_id=eq.${escapeFilter(session.tenantId)}&sku=eq.${escapeFilter(sku)}&limit=1`);
    const product = rows?.[0];
    if (!product) return res.status(404).json({ ok: false, error: "That SKU was not found in this workspace inventory." });
    assertListable(product);
    const result = await new WhatnotConnector().createListing(product, {
      tenantId: session.tenantId,
      dryRun: false,
      confirm: "CREATE_WHATNOT_DRAFT",
    });
    return res.status(200).json(result);
  } catch (error) {
    const status = Number(error.statusCode) || 502;
    const safeError = status >= 500 ? "Whatnot could not complete the draft request. Check the connection and review Whatnot before retrying." : error.message;
    return res.status(status).json({ ok: false, code: error.code || "whatnot_draft_failed", error: safeError });
  }
}
