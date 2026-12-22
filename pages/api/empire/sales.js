// GET /empire/sales: recent sales and what still has to be shipped, for the platform owner.
// Needs X-Empire-Key. Read-only, and no buyer details.
const { loadEnvConfig } = require("@next/env");
const { createClient } = require("@supabase/supabase-js");
const { requireEmpireKey } = require("../../../lib/requireEmpireKey");
const { ownerTenantId } = require("../../../lib/empireContract");
const { salesReport } = require("../../../lib/empireSales");
const { EbayConnector } = require("../../../lib/channels/apiConnectors");
const { readSold } = require("../../../lib/storefrontsRead");

const EVENT_LIMIT = 100;

async function readEbaySold(tenantId) {
  try {
    const accessToken = await new EbayConnector()._getAccessToken(tenantId);
    const headers = { Authorization: `Bearer ${accessToken}`, Accept: "application/json" };
    return await readSold(EbayConnector.apiBase(), headers, fetch);
  } catch (err) {
    console.error("[empire/sales] eBay:", err.message);
    return { available: false, note: "eBay sales could not be read right now", orders: [] };
  }
}

async function readEvents(tenantId) {
  const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
  const { data, error } = await db
    .from("marketplace_events")
    .select("event_key,marketplace,event_type,sku,quantity,payload,created_at")
    .eq("tenant_id", tenantId)
    .eq("event_type", "sale")
    .order("created_at", { ascending: false })
    .limit(EVENT_LIMIT);
  if (error) {
    console.error("[empire/sales] events:", error.message);
    return null;
  }
  return data || [];
}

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
    const [ebaySold, events] = await Promise.all([readEbaySold(tenantId), readEvents(tenantId)]);
    res.setHeader("Cache-Control", "no-store");
    return res.status(200).json(salesReport({ ebaySold, events }));
  } catch (err) {
    console.error("[empire/sales]", err.message);
    return res.status(502).json({ ok: false, error: "Sales could not be read right now" });
  }
}
