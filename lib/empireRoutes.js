const { rest } = require("./supabaseRest");
const { getEmpireTenantId, safeLabel, containsSensitiveText } = require("./empireContract");

const SITE_NAMES = ["ebay", "etsy", "shopify", "whatnot", "amazon", "woocommerce", "mercari", "poshmark", "depop", "facebook", "bonanza", "tiktokshop"];

function query(path, env = process.env) { return rest(env, "GET", path.startsWith("/") ? path : `/${path}`); }
function safeMessage(_error) { return "Connected data could not be read."; }
function tenantFilter(tenantId) { return `tenant_id=eq.${encodeURIComponent(tenantId)}`; }
function source(name, status, count = 0, note = null) { return { site: name, status, count, ...(note ? { note } : {}) }; }

async function fetchLiveSales(site, tenantId, env = process.env) {
  const { EbayConnector, EtsyConnector, ShopifyConnector } = require("./channels/apiConnectors");
  if (site === "whatnot") {
    const { WhatnotConnector } = require("./channels/WhatnotConnector");
    const orders = await new WhatnotConnector().importOrders({ tenantId, maxPages: 4, pageSize: 50 });
    return orders.map((order) => ({ id: order.id, marketplace: site, created_at: order.createdAt, total_amount: order.total, status: order.status, order_items: (order.items || []).map((item) => ({ title: item.title || "Sale" })) }));
  }
  if (site === "ebay") {
    const token = await new EbayConnector()._getAccessToken(tenantId);
    const base = EbayConnector.apiBase();
    const response = await fetch(`${base}/sell/fulfillment/v1/order?limit=100`, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, signal: AbortSignal.timeout(12000) });
    if (!response.ok) throw new Error("Live source unavailable");
    const body = await response.json();
    return (body.orders || []).map((order) => ({ id: order.orderId, marketplace: site, created_at: order.creationDate, status: order.orderFulfillmentStatus, total_amount: order.pricingSummary?.total?.value }));
  }
  if (site === "etsy") {
    const cached = await new EtsyConnector()._getAccessToken(tenantId);
    const response = await fetch(`${EtsyConnector.API_BASE}/shops/${encodeURIComponent(cached.shopId)}/receipts?limit=100&was_paid=true`, { headers: { Authorization: `Bearer ${cached.token}`, "x-api-key": env.ETSY_KEYSTRING || "" }, signal: AbortSignal.timeout(12000) });
    if (!response.ok) throw new Error("Live source unavailable");
    const body = await response.json();
    return (body.results || []).map((order) => ({ id: order.receipt_id, marketplace: site, created_at: order.create_timestamp ? new Date(order.create_timestamp * 1000).toISOString() : null, status: order.status, total_amount: order.grandtotal?.amount && order.grandtotal?.divisor ? order.grandtotal.amount / order.grandtotal.divisor : null }));
  }
  if (site === "shopify") {
    const connector = new ShopifyConnector();
    const cached = await connector._getAccessToken(tenantId);
    const store = String(cached.accountIdentifier || env.SHOPIFY_STORE_URL || "").replace(/^https?:\/\//, "").replace(/\/$/, "");
    if (!store) throw new Error("Live source unavailable");
    const response = await fetch(`https://${store}/admin/api/2024-10/orders.json?status=any&limit=100`, { headers: { "X-Shopify-Access-Token": cached.token, Accept: "application/json" }, signal: AbortSignal.timeout(12000) });
    if (!response.ok) throw new Error("Live source unavailable");
    const body = await response.json();
    return (body.orders || []).map((order) => ({ id: order.id, marketplace: site, created_at: order.created_at, status: order.fulfillment_status || order.financial_status, total_amount: Number(order.total_price) }));
  }
  throw new Error("Live order reading is not implemented for this linked site.");
}

async function readConnectedSites(tenantId, env = process.env) {
  try {
    const linked = await query(`tenant_marketplace_connections?${tenantFilter(tenantId)}&select=marketplace,environment,account_identifier`, env);
    const names = [...new Set((linked || []).map((row) => String(row.marketplace || "").toLowerCase()).filter(Boolean))].slice(0, 50);
    const results = await Promise.all(names.map(async (name) => {
      try {
        const sales = await fetchLiveSales(name, tenantId, env);
        return { source: source(name, "connected", sales.length), sales };
      } catch {
        return { source: source(name, "partial", 0, "Live site read failed; synced Boss Listers order data is shown when available."), sales: [] };
      }
    }));
    return { sources: results.map((result) => result.source), sales: results.flatMap((result) => result.sales) };
  } catch {
    return { sources: SITE_NAMES.map((name) => source(name, "unavailable", 0, "Could not verify linked-site status.")), sales: [] };
  }
}

function publicSale(row) {
  const items = Array.isArray(row.order_items) ? row.order_items : [];
  const item = items[0] || null;
  const num = (value) => value == null || value === "" || !Number.isFinite(Number(value)) ? null : Number(value);
  const raw = row.raw_data && typeof row.raw_data === "object" ? row.raw_data : {};
  const price = num(row.total_price ?? row.total_amount ?? row.subtotal ?? row.total ?? item?.price ?? item?.unit_price);
  const fee = num(row.marketplace_fee ?? row.fee_amount ?? raw.marketplace_fee ?? raw.fee_amount ?? item?.marketplace_fee);
  const shipping = num(row.shipping_cost ?? row.shipping_amount ?? raw.shipping_cost ?? raw.shipping_amount ?? item?.shipping_cost);
  const costs = items.length ? items.map((entry) => num(entry.cost ?? entry.unit_cost ?? entry.cost_of_goods)) : [num(row.cost_of_goods ?? raw.cost_of_goods)];
  const cost = costs.length && costs.every((value) => value != null) ? costs.reduce((sum, value) => sum + value, 0) : null;
  return {
    id: String(row.id || row.marketplace_order_id || ""),
    site: safeLabel(row.marketplace || row.platform || "unknown", 40),
    title: "Sale",
    sold_at: row.created_at || row.sold_at || null,
    status: safeLabel(row.order_status || row.status || "unknown", 40),
    price,
    fee,
    shipping,
    profit: price == null || fee == null || shipping == null || cost == null ? null : Number((price - fee - shipping - cost).toFixed(2)),
  };
}

async function getSales(env = process.env) {
  const tenantId = getEmpireTenantId(env);
  const [rows, live] = await Promise.all([
    query(`orders?${tenantFilter(tenantId)}&select=id,marketplace,marketplace_order_id,order_status,created_at,total_price,raw_data,order_items(title,unit_price,quantity,subtotal)&order=created_at.desc&limit=200`, env),
    readConnectedSites(tenantId, env),
  ]);
  const sales = (rows || []).map(publicSale);
  const existing = new Set(sales.map((sale) => `${sale.site.toLowerCase()}:${sale.id}`));
  for (const row of live.sales) {
    const sale = publicSale(row);
    const key = `${sale.site.toLowerCase()}:${sale.id}`;
    if (!existing.has(key)) { sales.push(sale); existing.add(key); }
  }
  for (const item of live.sources) if (["connected", "partial"].includes(item.status)) item.count = sales.filter((sale) => sale.site.toLowerCase() === item.site).length;
  return { ok: true, sales, sources: live.sources };
}

async function getIssues(env = process.env) {
  const tenantId = getEmpireTenantId(env);
  const sources = [];
  const issues = [];
  const live = await readConnectedSites(tenantId, env);
  sources.push(...live.sources);
  for (const [table, label, deadlineField, issueField] of [
    ["store_return_inbox", "returns", null, "kind"],
    ["orders", "orders", null, "order_status"],
  ]) {
    try {
      const select = table === "orders"
        ? "id,marketplace,marketplace_order_id,order_status,created_at,raw_data"
        : "id,kind,state,created_at";
      const rows = await query(`${table}?${tenantFilter(tenantId)}&select=${select}&limit=200`, env);
      sources.push(source(label, "ok", rows.length));
      for (const row of rows || []) {
        const status = String(row.state || row.order_status || "").toLowerCase();
        const isIssue = table === "store_return_inbox" ? status === "open" : ["pending", "paid", "unfulfilled", "late", "issue", "exception"].includes(status);
        if (!isIssue) continue;
        const raw = row.raw_data && typeof row.raw_data === "object" ? row.raw_data : {};
        const deadlineValue = (deadlineField && row[deadlineField]) || raw.ship_by || raw.shipping_deadline || raw.deadline_at || null;
        const deadline = deadlineValue ? new Date(deadlineValue) : null;
        const hours = deadline && Number.isFinite(deadline.getTime()) ? Number(((deadline.getTime() - Date.now()) / 3600000).toFixed(1)) : null;
        issues.push({ id: String(row.id), type: label, site: safeLabel(row.marketplace || "store", 40), status: safeLabel(status || "open", 40), summary: label === "returns" ? "Return requires review" : "Order requires attention", deadline: deadline && Number.isFinite(deadline.getTime()) ? deadline.toISOString() : null, hours_left: hours });
      }
    } catch {
      sources.push(source(label, "unavailable", 0, safeMessage()));
    }
  }
  issues.sort((a, b) => (a.hours_left ?? Infinity) - (b.hours_left ?? Infinity));
  return { ok: true, issues, sources };
}

async function listBuilders(env = process.env) {
  const tenantId = getEmpireTenantId(env);
  const readChats = async () => {
    if (env.EMPIRE_BUDDY_SAVED_CHATS_URL) {
      const response = await fetch(env.EMPIRE_BUDDY_SAVED_CHATS_URL, { headers: { Authorization: `Bearer ${env.EMPIRE_BOSSLISTERS_BUDDY_KEY || ""}`, Accept: "application/json" }, signal: AbortSignal.timeout(12000) });
      if (!response.ok) throw new Error("Saved chat source unavailable");
      const body = await response.json();
      return Array.isArray(body) ? body : Array.isArray(body.chats) ? body.chats : [];
    }
    return query(`buddy_saved_chats?${tenantFilter(tenantId)}&select=id,title,updated_at&order=updated_at.desc&limit=100`, env);
  };
  const [builderResult, chatResult] = await Promise.allSettled([
    query(`empire_builders?${tenantFilter(tenantId)}&select=id,status,prompt,approval_required,run_id,result,created_at,updated_at&order=created_at.desc&limit=100`, env),
    readChats(),
  ]);
  const builders = builderResult.status === "fulfilled" ? builderResult.value : [];
  const chats = chatResult.status === "fulfilled" ? chatResult.value : [];
  const notes = [];
  if (builderResult.status === "rejected") notes.push("Saved builder runs could not be read.");
  if (chatResult.status === "rejected") notes.push("Buddy saved chats could not be read.");
  return { ok: true, builders: (builders || []).map((row) => ({ id: String(row.id), status: safeLabel(row.status, 40), approval_required: Boolean(row.approval_required), run_id: row.run_id || null, created_at: row.created_at, updated_at: row.updated_at })), chats: (chats || []).map((row) => ({ id: String(row.id), updated_at: row.updated_at })), ...(notes.length ? { notes } : {}) };
}

async function createBuilder(body = {}, env = process.env) {
  const tenantId = getEmpireTenantId(env);
  if (body.action === "resume" || body.resume === true) {
    const builderId = String(body.builder_id || "");
    if (!builderId || builderId.length > 80) return { status: 400, body: { ok: false, error: "A saved builder id is required to resume." } };
    const rows = await query(`empire_builders?${tenantFilter(tenantId)}&id=eq.${encodeURIComponent(builderId)}&select=id,status,run_id,approval_required`, env);
    const saved = rows?.[0];
    if (!saved) return { status: 404, body: { ok: false, error: "Saved builder run not found." } };
    if (saved.approval_required || saved.status === "approval_required") return { status: 409, body: { ok: false, error: "This prompt requires approval before it can run." } };
    if (!saved.run_id) return { status: 409, body: { ok: false, error: "No saved Buddy run is available to resume." } };
    if (!env.EMPIRE_BUILDER_RESUME_URL) return { status: 503, body: { ok: false, error: "Builder resume service is not configured." } };
    const resumed = await fetch(env.EMPIRE_BUILDER_RESUME_URL, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.EMPIRE_BOSSLISTERS_BUDDY_KEY || ""}` }, body: JSON.stringify({ run_id: saved.run_id }), signal: AbortSignal.timeout(15000) });
    if (!resumed.ok) return { status: 502, body: { ok: false, error: "Saved builder run could not be resumed." } };
    return { status: 202, body: { ok: true, builder: { id: String(saved.id), status: "running", approval_required: false, run_id: String(saved.run_id) } } };
  }
  const prompt = String(body.prompt || "").trim();
  if (!prompt || prompt.length > 400) return { status: 400, body: { ok: false, error: "Prompt is required and must be at most 400 characters." } };
  const sensitive = containsSensitiveText(prompt);
  const record = { tenant_id: tenantId, prompt, status: sensitive ? "approval_required" : "queued", approval_required: sensitive, run_id: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
  const created = await rest(env, "POST", "/empire_builders", record, { Prefer: "return=representation" });
  const builder = Array.isArray(created) ? created[0] : created;
  if (sensitive) return { status: 202, body: { ok: true, builder: builder ? { id: String(builder.id), status: "approval_required", approval_required: true, run_id: null } : null } };
  if (!env.EMPIRE_BUDDY_BUILDER_URL) return { status: 503, body: { ok: false, error: "Buddy builder service is not configured.", builder: builder ? { id: String(builder.id), status: "queued", approval_required: false } : null } };
  const response = await fetch(env.EMPIRE_BUDDY_BUILDER_URL, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.EMPIRE_BOSSLISTERS_BUDDY_KEY || ""}` }, body: JSON.stringify({ prompt }), signal: AbortSignal.timeout(20000) });
  if (!response.ok) return { status: 502, body: { ok: false, error: "Buddy builder task could not be submitted.", builder: builder ? { id: String(builder.id), status: "queued", approval_required: false } : null } };
  const buddyResponse = await response.json().catch(() => ({}));
  const runId = typeof buddyResponse.run_id === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(buddyResponse.run_id) ? buddyResponse.run_id : null;
  const builderStatus = ["queued", "running", "complete", "failed"].includes(buddyResponse.status) ? buddyResponse.status : "running";
  if (builder?.id && runId) await rest(env, "PATCH", `/empire_builders?${tenantFilter(tenantId)}&id=eq.${encodeURIComponent(builder.id)}`, { run_id: runId, status: builderStatus, updated_at: new Date().toISOString() });
  return { status: 202, body: { ok: true, builder: builder ? { id: String(builder.id), status: builderStatus, approval_required: false, run_id: runId } : null } };
}

async function decide(kind, action, id, env = process.env) {
  const tenantId = getEmpireTenantId(env);
  const rows = await query(`empire_decisions?${tenantFilter(tenantId)}&id=eq.${encodeURIComponent(id)}&select=id,status,decision_type`, env);
  if (!rows?.length || rows[0].decision_type !== kind) return { status: 404, body: { ok: false, error: "Decision not found", applied: false } };
  if (["approved", "declined"].includes(String(rows[0].status).toLowerCase())) return { status: 409, body: { ok: false, error: "Decision already recorded", applied: false } };
  const next = action === "approve" ? "approved" : "declined";
  const updated = await rest(env, "PATCH", `/empire_decisions?${tenantFilter(tenantId)}&id=eq.${encodeURIComponent(id)}&status=eq.pending&select=id`, { status: next, decision_type: kind, decided_at: new Date().toISOString() }, { Prefer: "return=representation" });
  if (!Array.isArray(updated) || !updated.length) return { status: 409, body: { ok: false, error: "Decision already recorded", applied: false } };
  return { status: 200, body: { ok: true, id, decision: next, applied: false, note: "Recorded locally; no change was sent to the selling site." } };
}

async function getCardBrain(env = process.env) {
  const { listBatches } = require("./cardBrainBatch");
  const tenantId = getEmpireTenantId(env);
  try {
    const batches = await listBatches(tenantId, 20);
    const cards = [];
    for (const batch of batches) for (const item of batch.items || []) {
      if (item.identification?.status === "confirmed") cards.push({ batch_id: batch.id, item_id: item.id, status: item.status, fields: item.identification.fields || {}, prices: item.prices || null, decision: item.decision || null });
    }
    return { ok: true, cards };
  } catch { return { ok: true, cards: [], notes: ["Card Brain saved data could not be read."] }; }
}

module.exports = { query, readConnectedSites, publicSale, getSales, getIssues, listBuilders, createBuilder, decide, getCardBrain, safeMessage };
