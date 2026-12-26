// POST /api/omni-lister/save
// Saves an extracted Omni-Lister product straight to the tenant's Supabase
// products table (unpublished). Shared core lives in lib/omniSave.js and is
// also used by the Buddy confirm-card action omni_save_product.

const { requireSession } = require("../../../lib/requireSession");
const { gateTrialAction, recordTrialAction } = require("../../../lib/trial/trialGate");
const { saveOmniListerProduct } = require("../../../lib/omniSave");
const { assertListable } = require("../../../lib/listingGuards");

export const config = { api: { bodyParser: { sizeLimit: "20mb" } } };

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const session = await requireSession(req, res);
  if (!session) return;

  // Any client-supplied tenantId is deliberately ignored: the tenant always
  // comes from the authenticated session.
  const { product: rawProduct, item, metadata } = req.body || {};
  const product = rawProduct || item;

  // Cheap checks before the trial gate, matching the order this route
  // has always used: validate input, block the item, then gate the work.
  if (!product || !product.title) {
    return res.status(400).json({
      ok: false,
      error: "Product data with at least a title is required.",
    });
  }

  // Blocked items can't be drafted either, so they can't be pushed out later.
  try {
    assertListable(product);
  } catch (err) {
    return res.status(err.statusCode || 403).json({ ok: false, error: err.message });
  }

  // A saved draft is one free action. Check before the work, record after.
  const gate = await gateTrialAction(session, res, "draft");
  if (!gate) return;

  const out = await saveOmniListerProduct({ session, product, body: { metadata } });
  if (!out.ok) {
    return res.status(out.status).json(out.json);
  }

  const trial = await recordTrialAction(session, "draft", out.sku);
  return res.status(200).json({ ...out.json, trial });
}
