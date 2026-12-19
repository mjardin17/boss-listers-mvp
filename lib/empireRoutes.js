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
    return orders.map((order) => ({ id: order.id, marketplace: site, created_at: order.createdAt, total_amount: order.total, status: order.status, order_items: (order.items || []).map((item) => ({ title: item.title || "Sale", sku: item.sku || null, marketplace_item_id: item.productId || item.variantId || item.id || null })) }));
  }
  if (site === "ebay") {
    const token = await new EbayConnector()._getAccessToken(tenantId);
    const base = EbayConnector.apiBase();
    const response = await fetch(`${base}/sell/fulfillment/v1/order?limit=100`, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, signal: AbortSignal.timeout(12000) });
    if (!response.ok) throw new Error("Live source unavailable");
    const body = await response.json();
    return (body.orders || []).map((order) => ({ id: order.orderId, marketplace: site, created_at: order.creationDate, status: order.orderFulfillmentStatus, total_amount: order.pricingSummary?.total?.value, order_items: (order.lineItems || []).map((item) => ({ title: item.title || "Sale", sku: item.sku || null, marketplace_item_id: item.legacyItemId || item.itemId || item.lineItemId || null })) }));
  }
  if (site === "etsy") {
    const cached = await new EtsyConnector()._getAccessToken(tenantId);
    const response = await fetch(`${EtsyConnector.API_BASE}/shops/${encodeURIComponent(cached.shopId)}/receipts?limit=100&was_paid=true`, { headers: { Authorization: `Bearer ${cached.token}`, "x-api-key": env.ETSY_KEYSTRING || "" }, signal: AbortSignal.timeout(12000) });
    if (!response.ok) throw new Error("Live source unavailable");
    const body = await response.json();
    return (body.results || []).map((order) => ({ id: order.receipt_id, marketplace: site, created_at: order.create_timestamp ? new Date(order.create_timestamp * 1000).toISOString() : null, status: order.status, total_amount: order.grandtotal?.amount && order.grandtotal?.divisor ? order.grandtotal.amount / order.grandtotal.divisor : null, order_items: (order.transactions || []).map((item) => ({ title: item.title || "Sale", sku: item.sku || null, marketplace_item_id: item.listing_id || null })) }));
  }
  if (site === "shopify") {
    const connector = new ShopifyConnector();
    const cached = await connector._getAccessToken(tenantId);
    const store = String(cached.accountIdentifier || env.SHOPIFY_STORE_URL || "").replace(/^https?:\/\//, "").replace(/\/$/, "");
    if (!store) throw new Error("Live source unavailable");
    const response = await fetch(`https://${store}/admin/api/2024-10/orders.json?status=any&limit=100`, { headers: { "X-Shopify-Access-Token": cached.token, Accept: "application/json" }, signal: AbortSignal.timeout(12000) });
    if (!response.ok) throw new Error("Live source unavailable");
    const body = await response.json();
    return (body.orders || []).map((order) => ({ id: order.id, marketplace: site, created_at: order.created_at, status: order.fulfillment_status || order.financial_status, total_amount: Number(order.total_price), order_items: (order.line_items || []).map((item) => ({ title: item.title || "Sale", sku: item.sku || null, marketplace_item_id: item.variant_id || item.product_id || null })) }));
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
  const marketplace = safeLabel(row.marketplace || row.platform || "unknown", 40);
  const soldAt = row.created_at || row.sold_at || null;
  const status = safeLabel(row.order_status || row.status || "unknown", 40);
  const shippedAt = row.shipped_at || raw.shipped_at || raw.fulfilled_at || null;
  const shipByValue = row.ship_by || row.shipBy || raw.ship_by || raw.shipBy || raw.shipping_deadline || null;
  const shipByDate = shipByValue ? new Date(shipByValue) : null;
  const shipBy = shipByDate && Number.isFinite(shipByDate.getTime()) ? shipByDate.toISOString() : null;
  const shipped = typeof row.shipped === "boolean" ? row.shipped : typeof raw.shipped === "boolean" ? raw.shipped : Boolean(shippedAt) || ["shipped", "fulfilled", "complete", "completed"].includes(status.toLowerCase());
  return {
    id: safeLabel(row.id || row.marketplace_order_id || "", 120),
    marketplace,
    sku: item?.sku == null ? null : safeLabel(item.sku, 100),
    soldAt,
    site: marketplace,
    title: safeLabel(item?.title || row.title || "Sale", 160),
    sold_at: soldAt,
    ship_by: shipBy,
    shipped,
    status,
    price,
    fee,
    shipping,
    profit: price == null || fee == null || shipping == null || cost == null ? null : Number((price - fee - shipping - cost).toFixed(2)),
  };
}

async function reconcileDecisionOutcomes(tenantId, rows, env = process.env) {
  try {
    const waiting = await query(`empire_decision_outcomes?${tenantFilter(tenantId)}&status=eq.waiting&select=id,decision_id,site,sku,listing_id,changed_at,new_price&limit=200`, env);
    const recorded = [];
    for (const outcome of waiting || []) {
      const changedMs = Date.parse(outcome.changed_at || "");
      const saleRow = (rows || []).filter((row) => String(row.marketplace || "").toLowerCase() === String(outcome.site || "").toLowerCase())
        .filter((row) => Array.isArray(row.order_items) && row.order_items.some((item) => (outcome.sku && String(item.sku || "") === String(outcome.sku)) || (outcome.listing_id && String(item.marketplace_item_id || "") === String(outcome.listing_id))))
        .filter((row) => Date.parse(row.created_at || "") > changedMs)
        .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))[0];
      if (!saleRow) continue;
      const sale = publicSale(saleRow);
      const soldAt = new Date(saleRow.created_at).toISOString();
      const daysToSale = Number(((Date.parse(soldAt) - changedMs) / 86400000).toFixed(2));
      const patch = { status: "recorded", next_sale_id: String(saleRow.id), next_sale_at: soldAt, days_to_sale: daysToSale, profit: sale.profit };
      const updated = await rest(env, "PATCH", `/empire_decision_outcomes?${tenantFilter(tenantId)}&id=eq.${encodeURIComponent(outcome.id)}&status=eq.waiting`, patch);
      recorded.push({ sale_id: String(saleRow.id), decision_id: String(outcome.decision_id), days_to_sale: daysToSale, profit: sale.profit });
    }
    return recorded;
  } catch { return []; }
}

function sourceContractStatus(sources, siteName) {
  const rows = (sources || []).filter((item) => (siteName === "otherSites" ? item.site !== "ebay" : item.site === "ebay"));
  const ok = rows.every((item) => item.status !== "unavailable" && item.status !== "partial");
  const error = ok ? null : "One or more connected selling sites could not be read.";
  return { ok, count: rows.reduce((total, item) => total + (Number(item.count) || 0), 0), error };
}

function needsShipping(sales) {
  const statuses = new Set(["pending", "paid", "unfulfilled"]);
  return (sales || []).filter((sale) => statuses.has(String(sale.status || "").toLowerCase())).map((sale) => ({
    id: sale.id,
    marketplace: sale.marketplace,
    sku: sale.sku,
    soldAt: sale.soldAt,
  }));
}

async function getSales(env = process.env, days = 30) {
  const tenantId = getEmpireTenantId(env);
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const [rows, live] = await Promise.all([
    query(`orders?${tenantFilter(tenantId)}&created_at=gte.${encodeURIComponent(since)}&select=id,marketplace,marketplace_order_id,order_status,created_at,total_price,raw_data,order_items(title,sku,marketplace_item_id,unit_price,quantity,subtotal)&order=created_at.desc&limit=200`, env),
    readConnectedSites(tenantId, env),
  ]);
  const sales = (rows || []).map(publicSale);
  const earned = await reconcileDecisionOutcomes(tenantId, rows || [], env);
  for (const sale of sales) {
    const outcomes = earned.filter((entry) => entry.sale_id === sale.id);
    if (outcomes.length) sale.what_this_decision_earned = outcomes.map(({ decision_id, days_to_sale, profit }) => ({ decision_id, days_to_sale, profit }));
  }
  const existing = new Set(sales.map((sale) => `${sale.site.toLowerCase()}:${sale.id}`));
  for (const row of live.sales) {
    const sale = publicSale(row);
    const key = `${sale.site.toLowerCase()}:${sale.id}`;
    if (!existing.has(key)) { sales.push(sale); existing.add(key); }
  }
  for (const item of live.sources) if (["connected", "partial"].includes(item.status)) item.count = sales.filter((sale) => sale.site.toLowerCase() === item.site).length;
  const sources = Object.fromEntries((live.sources || []).map((item) => [safeLabel(item.site, 40), {
    ok: item.status === "connected" || item.status === "ok",
    count: Number(item.count) || 0,
    error: item.status === "connected" || item.status === "ok" ? null : "Connected selling site could not be read.",
  }]));
  // Keep the established eBay/other-site summaries while also exposing each
  // connected marketplace by its actual site name as required by the contract.
  sources.ebay = { ...sourceContractStatus(live.sources, "ebay"), count: sales.filter((sale) => sale.marketplace.toLowerCase() === "ebay").length };
  sources.otherSites = { ...sourceContractStatus(live.sources, "otherSites"), count: sales.filter((sale) => sale.marketplace.toLowerCase() !== "ebay").length };
  for (const [siteName, state] of Object.entries(sources)) {
    if (siteName !== "otherSites" && siteName !== "ebay") state.count = sales.filter((sale) => sale.marketplace.toLowerCase() === siteName.toLowerCase()).length;
  }
  const complete = Object.values(sources).every((item) => item.ok === true);
  return { ok: true, complete, sales, sources, needsShipping: needsShipping(sales) };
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
        const title = label === "returns" ? "Return requires review" : "Order requires attention";
        const suppliedUrl = [raw.issue_url, raw.case_url, raw.return_url, raw.url].find((value) => typeof value === "string" && /^https:\/\//i.test(value) && !containsSensitiveText(value));
        let actionUrl;
        try {
          if (suppliedUrl) {
            const parsed = new URL(suppliedUrl);
            if (parsed.protocol !== "https:" || parsed.username || parsed.password) throw new Error("invalid action URL");
            actionUrl = parsed.toString();
          } else {
            const base = new URL(env.BOSSLISTERS_PUBLIC_URL || env.NEXT_PUBLIC_APP_URL || "https://www.ebay.com");
            if (base.protocol !== "https:" || base.username || base.password) throw new Error("invalid app URL");
            actionUrl = new URL(label === "returns" ? "/store-return" : "/orders", base.origin).toString();
          }
        } catch { actionUrl = "https://www.ebay.com/"; }
        issues.push({
          id: safeLabel(row.id, 80),
          label: label === "returns" ? "Return" : safeLabel(row.marketplace || "Order", 40),
          title,
          action: label === "returns" ? "Review return" : "Review order",
          url: actionUrl,
          type: label,
          site: safeLabel(row.marketplace || "store", 40),
          status: safeLabel(status || "open", 40),
          summary: title,
          deadline: deadline && Number.isFinite(deadline.getTime()) ? deadline.toISOString() : null,
          hours_left: hours,
        });
      }
    } catch {
      sources.push(source(label, "unavailable", 0, safeMessage()));
    }
  }
  issues.sort((a, b) => (a.hours_left ?? Infinity) - (b.hours_left ?? Infinity));
  const complete = sources.every((item) => item.status === "ok" || item.status === "connected");
  const notes = sources.filter((item) => !["ok", "connected"].includes(item.status)).map((item) => `${safeLabel(item.site, 40)} data is ${item.status}; some issue information may be missing.`);
  return { ok: notes.length === 0, issues, sources, complete, notes };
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
  return {
    ok: true,
    complete: notes.length === 0,
    builders: (builders || []).map((row) => ({ id: String(row.id), status: safeLabel(row.status, 40), approval_required: Boolean(row.approval_required), run_id: row.run_id || null, created_at: row.created_at, updated_at: row.updated_at })),
    chats: (chats || []).map((row) => ({ id: safeLabel(row.id, 100), name: safeLabel(row.name || row.title || row.displayName || row.id, 120), account: safeLabel(row.account || row.account_label || "", 120) || null })),
    notes,
  };
}

const BUILDER_STAGES = new Set(["done", "needs_approval", "needs_josh", "no_box", "timeout", "failed"]);
const RISKY_BUILDER_ACTION = /\b(spend|spending|upgrade|upgrading|merge|merging|delete|deleting)\b/i;

function builderReply(stage, sent, runId = null, { ok = true, builderOk = false, chat = null, prompt = "" } = {}) {
  const safeStage = BUILDER_STAGES.has(stage) ? stage : "failed";
  const messages = {
    done: "Builder run completed.",
    needs_approval: "This run needs approval before it can be sent.",
    needs_josh: "This run needs Josh to review it.",
    no_box: "The builder service is not configured.",
    timeout: "The builder did not respond before the deadline.",
    failed: "The builder run could not be completed.",
  };
  return {
    ok: ok === true,
    builderOk: builderOk === true,
    stage: safeStage,
    chat: chat && typeof chat === "object" ? { id: safeLabel(chat.id || "", 100), name: safeLabel(chat.name || "", 120) } : null,
    prompt: safeLabel(prompt, 2000),
    reply: safeStage === "done" ? "Completed." : "",
    message: messages[safeStage],
    sent: sent === true,
    runId: typeof runId === "string" ? runId : null,
  };
}

async function createBuilder(body = {}, env = process.env) {
  const action = body?.action;
  if (action !== "run" && action !== "resume") return { status: 400, body: builderReply("failed", false, null, { ok: false }) };
  const chatName = typeof body.chatName === "string" ? body.chatName.trim() : "";
  const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
  const runIdInput = typeof body.runId === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(body.runId) ? body.runId : "";
  if (action === "run" && (!chatName || chatName.length > 160 || !prompt || prompt.length > 2000)) {
    return { status: 400, body: builderReply("failed", false, null, { ok: false, prompt }) };
  }
  if (action === "resume" && !runIdInput) return { status: 400, body: builderReply("failed", false, null, { ok: false }) };
  if (containsSensitiveText(chatName) || containsSensitiveText(prompt)) return { status: 400, body: builderReply("failed", false, null, { ok: false }) };
  if (action === "run" && RISKY_BUILDER_ACTION.test(prompt) && body.approved !== true) {
    return { status: 200, body: builderReply("needs_approval", false, null, { chat: { id: "", name: chatName }, prompt }) };
  }
  if (!env.EMPIRE_BUDDY_BUILDER_URL) return { status: 200, body: builderReply("no_box", false, null, { chat: { id: "", name: chatName }, prompt }) };
  let sent = false;
  try {
    const payload = action === "resume" ? { action: "resume", runId: runIdInput } : { action: "run", chatName, prompt, approved: body.approved === true };
    sent = action === "run";
    const response = await fetch(env.EMPIRE_BUDDY_BUILDER_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.EMPIRE_BOSSLISTERS_BUDDY_KEY || ""}` },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(1300),
    });
    if (response.status === 404) return { status: 404, body: { ...builderReply("failed", false, null, { ok: false, prompt }), error: `no saved chat named ${safeLabel(chatName, 120) || "unknown"}` } };
    if (!response.ok) return { status: 200, body: builderReply("failed", sent, null, { ok: false, prompt }) };
    const data = await response.json().catch(() => ({}));
    const stage = BUILDER_STAGES.has(data.stage) ? data.stage : (data.ok === true ? "done" : "failed");
    const candidateRunId = data.runId || data.run_id || (action === "resume" ? runIdInput : null);
    const validRunId = typeof candidateRunId === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(candidateRunId) ? candidateRunId : null;
    const remoteSent = typeof data.sent === "boolean" ? data.sent : sent;
    const reply = builderReply(stage, remoteSent, validRunId, {
      ok: true,
      builderOk: data.builderOk !== false && stage !== "failed",
      chat: { id: data.chat?.id || data.chatId || "", name: data.chat?.name || chatName },
      prompt,
    });
    return { status: 200, body: reply };
  } catch (error) {
    const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
    return { status: 200, body: builderReply(timedOut ? "timeout" : "failed", sent, action === "resume" ? runIdInput : null, { ok: false, prompt }) };
  }
}

async function decide(kind, action, id, env = process.env, deps = {}) {
  const tenantId = getEmpireTenantId(env);
  const rows = await query(`empire_decisions?${tenantFilter(tenantId)}&id=eq.${encodeURIComponent(id)}&select=id,status,decision_type,payload,result,attempts`, env);
  const record = rows?.[0];
  if (!record || record.decision_type !== kind) return { status: 404, body: { ok: false, error: "Decision not found", applied: false, status: "not_found" } };
  if (record.status !== "pending") return { status: 409, body: { ok: false, error: "Decision already recorded", applied: false, status: safeLabel(record.status, 40) } };
  const attemptedAt = new Date().toISOString();
  const attempts = Array.isArray(record.attempts) ? record.attempts : [];
  if (action === "decline") {
    const attempt = { action: "decline", attempted_at: attemptedAt, result: "declined", applied: false };
    const updated = await rest(env, "PATCH", `/empire_decisions?${tenantFilter(tenantId)}&id=eq.${encodeURIComponent(id)}&status=eq.pending&select=id`, { status: "declined", decided_at: attemptedAt, attempts: [...attempts, attempt], result: { applied: false, reason: "Proposal declined; selling site was not changed." } }, { Prefer: "return=representation" });
    if (!Array.isArray(updated) || !updated.length) return { status: 409, body: { ok: false, error: "Decision already recorded", applied: false } };
    return { status: 200, body: { ok: true, id, decision: "decline", status: "declined", applied: false, reason: "Proposal declined; selling site was not changed." } };
  }
  if (action !== "approve") return { status: 400, body: { ok: false, error: "Unknown decision action", applied: false } };
  if (env.EMPIRE_LIVE !== "1") {
    const attempt = { action: "approve", attempted_at: attemptedAt, result: "live_disabled", applied: false };
    const updated = await rest(env, "PATCH", `/empire_decisions?${tenantFilter(tenantId)}&id=eq.${encodeURIComponent(id)}&status=eq.pending&select=id`, { status: "approved", decided_at: attemptedAt, attempts: [...attempts, attempt], result: { applied: false, reason: "Live changes are disabled (EMPIRE_LIVE is not 1)." } }, { Prefer: "return=representation" });
    if (!Array.isArray(updated) || !updated.length) return { status: 409, body: { ok: false, error: "Decision already recorded", applied: false } };
    return { status: 200, body: { ok: true, id, decision: "approve", status: "approved", applied: false, reason: "Live changes are disabled (EMPIRE_LIVE is not 1)." } };
  }

  const started = { action: "approve", attempted_at: attemptedAt, result: "started", applied: false };
  const claimed = await rest(env, "PATCH", `/empire_decisions?${tenantFilter(tenantId)}&id=eq.${encodeURIComponent(id)}&status=eq.pending&select=id`, { status: "applying", attempts: [...attempts, started] }, { Prefer: "return=representation" });
  if (!Array.isArray(claimed) || !claimed.length) return { status: 409, body: { ok: false, error: "Decision already recorded", applied: false } };

  const payload = record.payload?.proposal && typeof record.payload.proposal === "object" ? record.payload.proposal : record.payload || {};
  const apply = deps.applyDecision || require("./channels/empireDecisionActions").applyDecision;
  let outcome;
  try { outcome = await apply({ kind, proposal: payload, tenantId, env }); }
  catch { outcome = { applied: false, results: [{ site: safeLabel(payload.site || payload.marketplace || "unknown", 40), applied: false, reason: "The selling site could not confirm the approved change." }] }; }
  if (!outcome || typeof outcome !== "object") outcome = { applied: false, results: [{ site: "unknown", applied: false, reason: "The selling site did not confirm the change." }] };

  let outcomeTracking = null;
  if (kind === "repricing" && outcome.applied === true) {
    const appliedResult = (outcome.results || []).find((item) => item?.applied && item.undo);
    if (appliedResult) {
      const target = payload || {};
      const outcomeSku = textOrNull(appliedResult.sku || target.sku);
      const outcomeListingId = textOrNull(appliedResult.listing_id || target.listing_id || target.listingId);
      if (!outcomeSku && !outcomeListingId) outcomeTracking = false;
      else try {
        await rest(env, "POST", "/empire_decision_outcomes", {
          tenant_id: tenantId, decision_id: id, site: safeLabel(appliedResult.site || target.site || "unknown", 40),
          sku: outcomeSku, listing_id: outcomeListingId,
          changed_at: attemptedAt, new_price: appliedResult.new_price ?? target.new_price ?? target.newPrice ?? target.price ?? null,
        }, { Prefer: "return=minimal" });
        outcomeTracking = true;
      } catch { outcomeTracking = false; }
    }
  }
  const applied = outcome.applied === true;
  const result = { applied, results: Array.isArray(outcome.results) ? outcome.results : [], ...(outcomeTracking === false ? { outcome_tracking: false } : {}) };
  const finishedAt = new Date().toISOString();
  const finalAttempt = { action: "approve", attempted_at: attemptedAt, finished_at: finishedAt, result: applied ? "applied" : "not_applied", applied, sites: result.results };
  const finalStatus = applied ? "applied" : "approved";
  await rest(env, "PATCH", `/empire_decisions?${tenantFilter(tenantId)}&id=eq.${encodeURIComponent(id)}&status=eq.applying`, { status: finalStatus, decided_at: finishedAt, result, attempts: [...attempts, started, finalAttempt] });
  return { status: 200, body: { ok: true, id, decision: "approve", status: applied ? "applied" : "approved", applied, results: result.results, ...(outcomeTracking === false ? { outcome_tracking: false } : {}) } };
}

function textOrNull(value) { return value == null || value === "" ? null : String(value).slice(0, 160); }

function decisionResponse(result, kind, action, id = null) {
  const statusCode = result.status;
  const body = result.body || {};
  const status = body.status || (statusCode === 404 ? "not_found" : statusCode === 409 ? "already_decided" : statusCode === 401 || statusCode === 503 ? "unauthorized" : statusCode === 200 ? (body.applied ? "applied" : action === "approve" ? "approved" : "declined") : "failed");
  return {
    status: statusCode,
    body: {
      ...body,
      ok: body.ok === true,
      route: kind,
      id: body.id || id || null,
      decision: body.decision || action,
      status,
      applied: body.applied === true,
    },
  };
}

async function handleDecisionRequest(request, kind, action, env = process.env, deps = {}) {
  const { requireEmpireKey, requireEmpireEditKey } = require("./requireEmpireKey");
  const shared = requireEmpireKey(request, env);
  if (!shared.ok) return decisionResponse({ status: shared.status, body: { ok: false, error: shared.error, applied: false } }, kind, action);
  const edit = requireEmpireEditKey(request, env);
  if (!edit.ok) return decisionResponse({ status: edit.status, body: { ok: false, error: edit.error, applied: false } }, kind, action);
  let body;
  try { body = await request.json(); } catch { return decisionResponse({ status: 400, body: { ok: false, error: "Invalid JSON body", applied: false } }, kind, action); }
  const id = body?.id ?? body?.decision_id;
  if (typeof id !== "string" || !id || id.length > 80) return decisionResponse({ status: 400, body: { ok: false, error: "Decision id must be a string of at most 80 characters", applied: false } }, kind, action);
  try { return decisionResponse(await decide(kind, action, id, env, deps), kind, action, id); }
  catch { return decisionResponse({ status: 502, body: { ok: false, error: "Decision attempt could not be recorded safely.", applied: false } }, kind, action, id); }
}

async function undoRepricing(id, env = process.env, deps = {}) {
  const tenantId = getEmpireTenantId(env);
  const rows = await query(`empire_decisions?${tenantFilter(tenantId)}&id=eq.${encodeURIComponent(id)}&select=id,status,decision_type,result,attempts,undo_status`, env);
  const record = rows?.[0];
  if (!record || record.decision_type !== "repricing") return { status: 404, body: { ok: false, error: "Applied repricing decision not found.", applied: false } };
  if (record.status !== "applied" || record.undo_status) return { status: 409, body: { ok: false, error: "This price change is not undoable or has already been undone.", applied: false } };
  const saved = (record.result?.results || []).find((item) => item?.applied === true && item.undo);
  if (!saved) return { status: 409, body: { ok: false, error: "No previous price was saved for this decision.", applied: false } };
  const now = new Date().toISOString();
  const attempts = Array.isArray(record.attempts) ? record.attempts : [];
  const started = { action: "undo", attempted_at: now, result: "started", applied: false };
  if (env.EMPIRE_LIVE !== "1") {
    await rest(env, "PATCH", `/empire_decisions?${tenantFilter(tenantId)}&id=eq.${encodeURIComponent(id)}&status=eq.applied&undo_status=is.null`, { attempts: [...attempts, { ...started, result: "live_disabled" }] });
    return { status: 409, body: { ok: false, error: "Live changes are disabled (EMPIRE_LIVE is not 1).", applied: false } };
  }
  const claim = await rest(env, "PATCH", `/empire_decisions?${tenantFilter(tenantId)}&id=eq.${encodeURIComponent(id)}&status=eq.applied&undo_status=is.null&select=id`, { undo_status: "undoing", attempts: [...attempts, started] }, { Prefer: "return=representation" });
  if (!Array.isArray(claim) || !claim.length) return { status: 409, body: { ok: false, error: "This price change is not undoable or has already been undone.", applied: false } };
  const undo = deps.undoPrice || require("./channels/empireDecisionActions").undoPrice;
  let result;
  try { result = await undo({ undo: saved.undo, tenantId, env }); }
  catch { result = { applied: false, reason: "The selling site could not confirm the price restore." }; }
  const finalStatus = result?.applied === true ? "undone" : "failed";
  const finalAttempt = { action: "undo", attempted_at: now, finished_at: new Date().toISOString(), result: finalStatus, applied: finalStatus === "undone", ...(result?.reason ? { reason: safeLabel(result.reason, 120) } : {}) };
  await rest(env, "PATCH", `/empire_decisions?${tenantFilter(tenantId)}&id=eq.${encodeURIComponent(id)}&undo_status=eq.undoing`, { undo_status: finalStatus, attempts: [...attempts, started, finalAttempt] });
  return { status: result?.applied ? 200 : 502, body: { ok: result?.applied === true, id, applied: result?.applied === true, ...(result?.reason ? { reason: safeLabel(result.reason, 120) } : {}) } };
}

async function handleUndoRequest(request, env = process.env, deps = {}) {
  const { requireEmpireKey, requireEmpireEditKey } = require("./requireEmpireKey");
  const shared = requireEmpireKey(request, env);
  if (!shared.ok) return { status: shared.status, body: { ok: false, error: shared.error, applied: false } };
  const edit = requireEmpireEditKey(request, env);
  if (!edit.ok) return { status: edit.status, body: { ok: false, error: edit.error, applied: false } };
  let body;
  try { body = await request.json(); } catch { return { status: 400, body: { ok: false, error: "Invalid JSON body", applied: false } }; }
  const id = body?.id ?? body?.decision_id;
  if (typeof id !== "string" || !id || id.length > 80) return { status: 400, body: { ok: false, error: "Decision id must be a string of at most 80 characters", applied: false } };
  try { return await undoRepricing(id, env, deps); }
  catch { return { status: 502, body: { ok: false, error: "Price undo attempt could not be recorded safely.", applied: false } }; }
}

async function getCardBrain(env = process.env, deps = {}) {
  const service = deps.cardBrain || require("./cardBrainBatch");
  const tenantId = getEmpireTenantId(env);
  try {
    const [batches, confirmedLessons] = await Promise.all([service.listBatches(tenantId, 20), service.listConfirmedLessons(tenantId, 100)]);
    const batchItems = batches.flatMap((batch) => (batch.items || []).map((item) => ({ batchId: batch.id, item })));
    const allItems = batchItems.map(({ item }) => item);
    const cards = batchItems.filter(({ item }) => item.identification?.status === "confirmed").map(({ batchId, item }, index) => ({ batch_id: batchId, item_id: item.id || `confirmed-${index + 1}`, status: item.status, fields: item.identification.fields || {}, prices: item.prices || null, decision: item.decision || null }));
    return {
      ok: true,
      complete: true,
      counts: { total: allItems.length, confirmed: cards.length, needs_review: allItems.filter((item) => item.reviewRequired === true || item.status === "needs_review").length },
      confirmed_lessons: (confirmedLessons || []).map((lesson) => ({
        text: safeLabel(lesson.text || `Confirmed identification: ${lesson.set || "unknown set"}, card ${lesson.cardNumber || "unknown number"}.`, 400),
      })),
      cards,
    };
  } catch {
    return { ok: true, complete: false, counts: { total: 0, confirmed: 0, needs_review: 0 }, confirmed_lessons: [], cards: [], notes: ["Card Brain saved data could not be read."] };
  }
}

module.exports = { query, readConnectedSites, publicSale, getSales, reconcileDecisionOutcomes, getIssues, listBuilders, createBuilder, decide, handleDecisionRequest, undoRepricing, handleUndoRequest, getCardBrain, safeMessage };
