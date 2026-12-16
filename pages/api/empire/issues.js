// GET /empire/issues: eBay returns, not-received requests, cases, buyer cancel requests, untracked orders and
// negative feedback that need the owner, read live from eBay — plus the time-critical warnings (a real no-scan
// answer at 24/72 hours for packages shipped in the last 21 days, deadlines at 48/24/6 hours) with eBay's own
// due times. eBay's own delivered time (GetOrders ActualDeliveryTime) stops a warning about that order; when
// scans cannot be checked there is one quiet line, never a per-order alarm. Needs X-Empire-Key. Read-only, and
// no buyer details. A failed eBay read is named in the report and never shown as an all-clear.
const { loadEnvConfig } = require("@next/env");
const { createClient } = require("@supabase/supabase-js");
const { requireEmpireKey } = require("../../../lib/requireEmpireKey");
const { ownerTenantId } = require("../../../lib/empireContract");
const { EbayConnector } = require("../../../lib/channels/apiConnectors");
const { readDeliveryTimes, readIssues, issuesReport, warningsReport } = require("../../../lib/buddy/postOrderWatch");

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  if (!requireEmpireKey(req, res)) return;
  loadEnvConfig(process.cwd());
  const tenantId = ownerTenantId();
  if (!tenantId) return res.status(503).json({ ok: false, error: "PLATFORM_OWNER_TENANT_ID is not set" });
  try {
    const ebay = new EbayConnector();
    const token = await ebay._getAccessToken(tenantId);
    const found = await readIssues({ token, refreshToken: () => ebay._getAccessToken(tenantId, false, true) });
    // eBay's own delivered times (GetOrders ActualDeliveryTime) count as proof of delivery;
    // a failed read is named in the notes instead of being hidden.
    const deliveryTimes = await readDeliveryTimes({ token }, found.notes);
    const db =
      process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
        ? createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } })
        : null;
    const warn = await warningsReport({ issues: found.issues, notes: found.notes, db, tenantId, deliveryTimes, now: Date.now() });
    res.setHeader("Cache-Control", "no-store");
    return res.status(200).json(issuesReport({ issues: found.issues, notes: warn.notes, warnings: warn.warnings }));
  } catch (err) {
    console.error("[empire/issues]", err.message);
    return res.status(502).json({ ok: false, error: "eBay issues could not be read right now" });
  }
}
