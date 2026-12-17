/**
 * POST /api/inventory/sync-ebay
 * Manually trigger an eBay inventory sync for the authenticated user's tenant.
 * Returns the result of the sync operation.
 *
 * Query params:
 *   - tenantId: Override tenant (admin only)
 *   - dryRun: "true"/"1" to simulate the sync without writing to Supabase
 *
 * Body (optional, for webhook):
 *   - trigger: "webhook" | "manual" | "scheduled"
 *   - webhookCode?: Webhook verification code
 *   - dryRun?: boolean — same effect as the query param; body wins if both are set
 */

const { runEbayInventorySync } = require("../../../lib/inventorySyncService");
const { resolveSession } = require("../../../lib/supabaseAuth");
const { gateTrialAction, recordTrialAction } = require("../../../lib/trial/trialGate");

export default async function handler(req, res) {
  // Only POST allowed
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  try {
    // Authenticate user and get tenant. resolveSession(env, accessToken)
    // needs the Supabase config plus the caller's own bearer token — never
    // the raw req object, which has neither.
    const authHeader = req.headers.authorization || "";
    const userAccessToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
    const session = userAccessToken
      ? await resolveSession(process.env, userAccessToken)
      : null;
    if (!session) {
      return res.status(401).json({ ok: false, error: "Unauthorized" });
    }

    const { tenantId: overrideTenantId, dryRun: dryRunQuery } = req.query;
    const { trigger = "manual", webhookCode, dryRun: dryRunBody } = req.body || {};
    const dryRun = dryRunBody !== undefined
      ? Boolean(dryRunBody)
      : dryRunQuery === "true" || dryRunQuery === "1";

    // Get user's tenant
    let tenantId = session.tenantId;
    if (overrideTenantId && session.isAdmin) {
      // Admin can override tenant
      tenantId = overrideTenantId;
    }

    if (!tenantId) {
      return res.status(400).json({
        ok: false,
        error: "No tenant found. User must be part of a tenant.",
      });
    }

    // A real sync is a free-trial action; a dry run writes nothing and is free.
    if (!dryRun) {
      const gate = await gateTrialAction(session, res, "sync");
      if (!gate) return;
    }

    console.log(
      `[api/inventory/sync-ebay] Syncing tenant ${tenantId} (trigger: ${trigger}, dryRun: ${dryRun})`
    );

    let run;
    try {
      run = await runEbayInventorySync({ tenantId, userId: session.userId, trigger, dryRun });
    } catch (err) {
      if (err.statusCode === 502) {
        return res.status(502).json({ ok: false, error: err.message, detail: err.detail, trigger });
      }
      throw err;
    }
    const { itemsSeen, syncResult } = run;

    const trial = dryRun ? null : await recordTrialAction(session, "sync", "ebay");

    return res.status(200).json({
      ok: true,
      trigger,
      dryRun,
      trial,
      itemsSeen,
      created: syncResult.created,
      updated: syncResult.updated,
      skipped: syncResult.skipped,
      errors: syncResult.errors,
      conflicts: syncResult.conflicts,
      message: dryRun
        ? `Dry run: would create ${syncResult.created} and update ${syncResult.updated} products (nothing written)`
        : `Synced ${syncResult.created} new and updated ${syncResult.updated} existing products`,
    });
  } catch (err) {
    console.error("[api/inventory/sync-ebay] Unhandled error:", err.message);
    return res.status(500).json({
      ok: false,
      error: "Internal server error",
      detail: process.env.NODE_ENV === "development" ? err.message : undefined,
    });
  }
}
