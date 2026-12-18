// POST /api/inventory/sync-shopify
// Syncs all products from connected Shopify store into local inventory database.
// Idempotent on SKU — re-running this endpoint safely updates existing products.

const { runShopifyInventorySync } = require("../../../lib/inventorySyncService");
const { resolveSession } = require("../../../lib/supabaseAuth");
const { gateTrialAction, recordTrialAction } = require("../../../lib/trial/trialGate");

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  try {
    // resolveSession(env, accessToken) needs the Supabase config plus the
    // caller's own bearer token — never the raw req object, which has
    // neither.
    const authHeader = req.headers.authorization || "";
    const userAccessToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
    const session = userAccessToken
      ? await resolveSession(process.env, userAccessToken)
      : null;
    if (!session) {
      return res.status(401).json({ ok: false, error: "Unauthorized" });
    }

    const tenantId = session.tenantId;
    if (!tenantId) {
      return res.status(400).json({
        ok: false,
        error: "No tenant found. User must be part of a tenant.",
      });
    }

    // A real sync is one free-trial action: check before the work, record after.
    const gate = await gateTrialAction(session, res, "sync");
    if (!gate) return;

    console.log(`[api/inventory/sync-shopify] Syncing tenant ${tenantId}`);

    let run;
    try {
      run = await runShopifyInventorySync({ tenantId, userId: session.userId, trigger: "manual" });
    } catch (err) {
      if (err.statusCode === 502) {
        return res.status(502).json({ ok: false, error: err.message, detail: err.detail });
      }
      throw err;
    }

    if (run.empty) {
      return res.status(200).json({
        ok: true,
        itemsSeen: 0,
        created: 0,
        updated: 0,
        skipped: 0,
        errors: 0,
        message: "No products found in Shopify store",
      });
    }

    const trial = await recordTrialAction(session, "sync", "shopify");
    return res.status(200).json({
      ok: true,
      itemsSeen: run.itemsSeen,
      created: run.created,
      updated: run.updated,
      skipped: 0,
      errors: run.errors,
      trial,
      message: `Synced ${run.created} new and updated ${run.updated} existing products from Shopify`,
    });
  } catch (err) {
    console.error("[api/inventory/sync-shopify] Unhandled error:", err.message);
    return res.status(500).json({
      ok: false,
      error: "Internal server error",
      detail: process.env.NODE_ENV === "development" ? err.message : undefined,
    });
  }
}
