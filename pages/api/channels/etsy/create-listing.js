// POST /api/channels/etsy/create-listing
// body: { product, dryRun?, targetState?, confirm? }
//
// Proxies to EtsyConnector.createListing(), which proxies to the internal
// Python bridge service (scripts/listing_service.py in video-bot-pipeline)
// wrapping the canonical lib/etsy_listing.py client. This route holds no
// Etsy listing logic of its own — mirrors
// pages/api/channels/ebay/create-listing.js.
//
// dryRun defaults to true here too. Unlike eBay, dryRun:false alone does
// NOT mean "really publish" for Etsy — creating a draft is free and
// buyer-invisible, so only targetState:"active" is the money/live boundary
// (enforced inside the bridge service, per-platform armed).

const { EtsyConnector } = require("../../../../lib/channels/apiConnectors");
const { requireSession } = require("../../../../lib/requireSession");
const { assertListable } = require("../../../../lib/listingGuards");
const { gateTrialAction, recordTrialAction } = require("../../../../lib/trial/trialGate");

const connector = new EtsyConnector();

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  // Resolve the tenant from the caller's OWN session token — same safety
  // property as the eBay route: a customer can only ever create listings
  // under their own connected Etsy shop, never one asserted in the body.
  const session = await requireSession(req, res);
  if (!session) return;

  const { product, dryRun = true, targetState = "draft", confirm } = req.body || {};

  if (!product) {
    return res.status(400).json({
      ok: false,
      code: "missing_fields",
      error: "`product` is required in the request body.",
    });
  }

  try {
    assertListable(product);
  } catch (err) {
    return res.status(err.statusCode || 403).json({ ok: false, code: "blocked_item", error: err.message });
  }

  // Previews are free. A real call is a job: "active" is a live listing, a
  // draft target is a draft. Check the trial before the call.
  const isRealCall = dryRun === false;
  if (isRealCall && targetState === "active" && session.role !== "owner") {
    return res.status(403).json({ ok: false, error: "Only the workspace owner can approve a live Etsy listing." });
  }
  const kind = targetState === "active" ? "publish" : "draft";
  if (isRealCall) {
    const gate = await gateTrialAction(session, res, kind);
    if (!gate) return;
  }

  try {
    const result = await connector.createListing(product, {
      dryRun, targetState, confirm, tenantId: session.tenantId,
    });
    if (isRealCall) {
      const trial = await recordTrialAction(session, kind, product.sku);
      return res.status(200).json({ ...result, trial });
    }
    return res.status(200).json(result);
  } catch (err) {
    // Only .message is logged — never the token, never etsyBody, matching
    // the existing convention for the eBay route.
    console.error("[api/channels/etsy/create-listing]", err.code || "error", err.message);
    return res.status(err.statusCode || 500).json({
      ok: false,
      code: err.code || "internal_error",
      error: err.message,
      step: err.step,
      listingId: err.listingId,
    });
  }
}
