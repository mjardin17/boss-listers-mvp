// POST /api/post-check/run
// Checks every recorded post of the signed-in tenant (or one SKU) against each
// store's own API and returns the report. Read-only: it never posts.

const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
const { runPostCheck } = require("../../../lib/postChecker/service");
const { buildDeps } = require("../../../lib/postChecker/wiring");

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return;
  if (!enforceTenantRateLimit(session, res, "post-check-run", { max: 30 })) return;

  const rawSku = req.body && req.body.sku;
  const sku = typeof rawSku === "string" && rawSku.trim() ? rawSku.trim().slice(0, 100) : undefined;

  try {
    const report = await runPostCheck({ tenantId: session.tenantId, sku }, buildDeps());
    return res.status(200).json({ ok: true, ...report });
  } catch (err) {
    console.error("[api/post-check/run]", err.message);
    return res.status(500).json({ ok: false, error: "The post check could not run. Please try again." });
  }
}
