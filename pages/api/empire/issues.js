// GET /empire/issues: eBay returns, not-received requests, cases, untracked orders and negative feedback that
// need the owner, read live from eBay. Needs X-Empire-Key. Read-only, and no buyer details.
const { loadEnvConfig } = require("@next/env");
const { requireEmpireKey } = require("../../../lib/requireEmpireKey");
const { ownerTenantId } = require("../../../lib/empireContract");
const { EbayConnector } = require("../../../lib/channels/apiConnectors");
const { readIssues, issuesReport } = require("../../../lib/buddy/postOrderWatch");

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
    res.setHeader("Cache-Control", "no-store");
    return res.status(200).json(issuesReport(found));
  } catch (err) {
    console.error("[empire/issues]", err.message);
    return res.status(502).json({ ok: false, error: "eBay issues could not be read right now" });
  }
}
