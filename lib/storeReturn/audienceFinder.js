const { createHash } = require("node:crypto");
const { tenantId, db, isCharizard } = require("./shared");

function payloadHash(payload) { return createHash("sha256").update(JSON.stringify(payload)).digest("hex"); }
function endpoint(path, env) {
  if (!env.AUDIENCE_FINDER_URL) return null;
  const base = new URL(env.AUDIENCE_FINDER_URL);
  if (base.protocol !== "https:") throw new Error("AUDIENCE_FINDER_URL must be HTTPS.");
  base.pathname = `${base.pathname.replace(/\/$/, "")}${path}`;
  return base.toString();
}

async function handoff(kind, item, options = {}) {
  const env = options.env || process.env;
  if (!env.AUDIENCE_FINDER_URL || !env.AUDIENCE_FINDER_API_KEY) return { state: "skipped", reason: "audience_finder_not_configured" };
  const tenant = options.tenant || tenantId(env);
  const fetchImpl = options.fetchImpl || fetch;
  if (!item || isCharizard(item)) return { state: "skipped", reason: "blocked_or_missing_item" };
  const sku = String(item.sku || item.id || "").trim();
  if (!sku) return { state: "skipped", reason: "sku_required" };
  const path = kind === "intake" ? "/api/campaign/audience/intake" : "/api/campaign/audience/sold";
  const url = endpoint(path, env);
  const body = {
    source: "bosslisters",
    event: kind,
    item: {
      sku,
      title: String(item.title || "").slice(0, 200),
      description: String(item.description || "").slice(0, 2000),
      category: item.category || null,
      condition: item.condition || null,
      price: Number.isFinite(Number(item.price)) ? Number(item.price) : null,
      image_url: /^https:\/\//i.test(String(item.image_url || item.imageUrl || "")) ? (item.image_url || item.imageUrl) : null,
      store_url: /^https:\/\//i.test(String(item.store_url || item.storeUrl || "")) ? (item.store_url || item.storeUrl) : null,
      commercial_url: kind === "intake" && /^https:\/\//i.test(String(item.commercial_url || item.commercialUrl || "")) ? (item.commercial_url || item.commercialUrl) : null,
    },
    sold_at: kind === "sold" ? (item.sold_at || item.soldAt || null) : undefined,
  };
  if (!url || !env.AUDIENCE_FINDER_API_KEY) return { state: "skipped", reason: "audience_finder_not_configured" };
  const hash = payloadHash(body);
  const existing = await db("GET", `/store_return_audience_handoffs?tenant_id=eq.${encodeURIComponent(tenant)}&item_sku=eq.${encodeURIComponent(sku)}&handoff_type=eq.${kind}&payload_hash=eq.${hash}&select=id,state&limit=1`, null, null, env);
  if (existing?.[0]?.state === "sent") return { state: "already_sent", id: existing[0].id };
  let row = existing?.[0] || null;
  if (row) await db("PATCH", `/store_return_audience_handoffs?id=eq.${encodeURIComponent(row.id)}`, { state: "pending", error_code: null, updated_at: new Date().toISOString() }, { Prefer: "return=minimal" }, env);
  else {
    const upsert = await db("POST", "/store_return_audience_handoffs?on_conflict=tenant_id,item_sku,handoff_type,payload_hash", {
      tenant_id: tenant, item_sku: sku, handoff_type: kind, payload_hash: hash, state: "pending",
    }, { Prefer: "resolution=ignore-duplicates,return=representation" }, env);
    row = Array.isArray(upsert) ? upsert[0] : upsert;
    if (!row) return { state: "already_queued" };
  }
  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${env.AUDIENCE_FINDER_API_KEY}`, "Content-Type": "application/json", "Idempotency-Key": `${tenant}:${kind}:${sku}:${hash}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(12000),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    await db("PATCH", `/store_return_audience_handoffs?id=eq.${encodeURIComponent(row.id)}`, { state: "sent", remote_id: String(result.id || result.intake_id || result.campaign_id || "") || null, result_data: { places: Array.isArray(result.places) ? result.places : Array.isArray(result.placements) ? result.placements : [] }, updated_at: new Date().toISOString() }, { Prefer: "return=minimal" }, env);
    return { state: "sent", id: row.id };
  } catch (error) {
    await db("PATCH", `/store_return_audience_handoffs?id=eq.${encodeURIComponent(row.id)}`, { state: "failed", error_code: String(error.message || "handoff_failed").slice(0, 80), updated_at: new Date().toISOString() }, { Prefer: "return=minimal" }, env).catch(() => {});
    console.warn(`[audience-finder:${kind}]`, error.message);
    return { state: "failed", id: row.id };
  }
}

function sendFinishedCommercial(item, options) { return handoff("intake", item, options); }
function notifyItemSold(item, options) { return handoff("sold", item, options); }

module.exports = { endpoint, handoff, sendFinishedCommercial, notifyItemSold };
