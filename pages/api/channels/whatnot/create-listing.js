// POST /api/channels/whatnot/create-listing
// body: { product (or listing), dryRun?, confirm? }
//
// Proxies to WhatnotConnector.createListing() (Seller API REST v2).
// dryRun defaults to true. Creating an unlisted draft requires confirm: "CREATE_WHATNOT_DRAFT"; it never goes live.

const { WhatnotConnector } = require("../../../../lib/channels/apiConnectors");
const { requireOwnerSession } = require("../../../../lib/requireSession");
const { ensurePublicUrl } = require("../../../../lib/supabaseStorage");

const connector = new WhatnotConnector();

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const session = await requireOwnerSession(req, res);
  if (!session) return;
  if (session.role !== "owner") {
    return res.status(403).json({ ok: false, code: "owner_required", error: "Owner access is required." });
  }

  const { product, listing, dryRun = true, confirm } = req.body || {};
  const listingData = product || listing;

  if (!listingData) {
    return res.status(400).json({
      ok: false,
      code: "missing_fields",
      error: "`product` or `listing` object is required in the request body.",
    });
  }

  if (Array.isArray(listingData.image_urls)) {
    listingData.image_urls = await Promise.all(listingData.image_urls.map(ensurePublicUrl));
  }

  try {
    const result = await connector.createListing(listingData, {
      dryRun, confirm, tenantId: session.tenantId,
    });
    return res.status(200).json(result);
  } catch (err) {
    return res.status(err.statusCode || 500).json({
      ok: false,
      code: err.code || "internal_error",
      error: err.message,
    });
  }
}
