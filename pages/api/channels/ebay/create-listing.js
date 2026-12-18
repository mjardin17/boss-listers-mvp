// POST /api/channels/ebay/create-listing
// body: { product, policies, dryRun?, confirm?, sandbox? }
//
// Proxies to EbayConnector.createListing(), which itself proxies to the
// internal Python bridge service (scripts/ebay_listing_service.py in the
// video-bot-pipeline repo) wrapping the canonical lib/ebay_listing.py
// client. This route holds no eBay listing logic of its own.
//
// dryRun defaults to true here too, matching every layer below it — a
// missing/omitted flag must never accidentally reach a live publish.

const { EbayConnector } = require("../../../../lib/channels/apiConnectors");
const { requireSession } = require("../../../../lib/requireSession");
const { assertListable } = require("../../../../lib/listingGuards");
const { gateTrialAction, recordTrialAction } = require("../../../../lib/trial/trialGate");
const { ensurePublicUrl } = require("../../../../lib/supabaseStorage");

const connector = new EbayConnector();

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  // Resolve the tenant from the caller's OWN session token — never from
  // anything the client sends in the body. This is what makes it safe:
  // a customer can only ever create listings under their own connected
  // eBay account, because tenantId is derived server-side from who they
  // are, not asserted by the request.
  const { product, policies, dryRun = true, confirm, sandbox = false, listingServiceToken } = req.body || {};

  // A dry run only builds a payload locally (no credentials, no tenant data,
  // no network), so it stays open for tooling; anything that can go live
  // needs a real session.
  let session = null;
  if (dryRun !== true) {
    session = await requireSession(req, res);
    if (!session) return;
    if (confirm === "PUBLISH_LIVE" && session.role !== "owner") {
      return res.status(403).json({ ok: false, error: "Only the workspace owner can approve a live eBay listing." });
    }
  }

  if (!product || !policies) {
    return res.status(400).json({
      ok: false,
      code: "missing_fields",
      error: "Both `product` and `policies` are required in the request body.",
    });
  }

  // Blocked items never reach eBay, not even as a draft offer.
  try {
    assertListable(product);
  } catch (err) {
    return res.status(err.statusCode || 403).json({ ok: false, code: "blocked_item", error: err.message });
  }

  // Only a real (non-preview) call is a job. Check the trial before it runs.
  if (session) {
    const gate = await gateTrialAction(session, res, "publish");
    if (!gate) return;
  }

  // Resolve any localhost/relative image URLs to public Supabase HTTPS URLs
  // before the connector builds the eBay payload. eBay's servers pull
  // product images by URL — they can't see localhost.
  if (session && Array.isArray(product.image_urls)) {
    product.image_urls = await Promise.all(product.image_urls.map(ensurePublicUrl));
  }

  try {
    const result = await connector.createListing(product, policies, {
      dryRun, confirm, sandbox, tenantId: session && session.tenantId, serviceToken: listingServiceToken,
    });
    // A real offer created = a draft job; a real live listing = a publish job.
    // Previews (dry_run true) are free.
    if (session && result && result.dry_run === false) {
      const trial = await recordTrialAction(session, result.published ? "publish" : "draft", product.sku);
      return res.status(200).json({ ...result, trial });
    }
    return res.status(200).json(result);
  } catch (err) {
    // Only .message is logged — never the token, never ebayBody (which
    // could echo request context back), matching the existing convention
    // in pages/api/channels/test.js.
    console.error("[api/channels/ebay/create-listing]", err.code || "error", err.message);
    return res.status(err.statusCode || 500).json({
      ok: false,
      code: err.code || "internal_error",
      error: err.message,
      step: err.step,
      offerId: err.offerId,
    });
  }
}
