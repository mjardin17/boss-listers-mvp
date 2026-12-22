const { requireOwnerSession } = require("../../../lib/requireSession");
const { service } = require("../../../lib/ads/service");
export default async function handler(req, res) {
  const owner = await requireOwnerSession(req, res);
  if (!owner) return;
  res.setHeader("Cache-Control", "no-store");
  try {
    const ads = service(owner.tenantId);
    if (req.method === "GET")
      return res.json({
        ok: true,
        ads: (await ads.snapshot()).feed,
        catalog: (await ads.inventory()).items,
        live: process.env.ADS_LIVE === "YES",
      });
    if (req.method !== "POST") return res.status(405).end();
    const { action, sku, name } = req.body || {};
    if (action !== "influencer") return res.status(400).end();
    const result = await ads.influencer(sku, name);
    return res.json({ ok: true, ...result });
  } catch {
    return res
      .status(409)
      .json({
        ok: false,
        error: "Check Ads storage, current proposal, live settings and platform status before retrying.",
      });
  }
}
