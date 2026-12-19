// Whatnot Show Prep: read only when building a candidate run list. Saving the
// list writes only to Boss Listers; it never adds a product to a Whatnot show.
const { requireSession } = require("../../../lib/requireSession");
const { rest } = require("../../../lib/supabaseRest");
const { WhatnotConnector } = require("../../../lib/channels/WhatnotConnector");
const { prepareShowItems, normalizeShowDate } = require("../../../lib/whatnotShowPrep");

function enc(value) { return encodeURIComponent(String(value)); }
async function getCandidates(tenantId, env = process.env) {
  const filters = enc(tenantId);
  const [products, orders, orderItems, followers, listingRows] = await Promise.all([
    rest(env, "GET", `/products?select=id,sku,title,quantity,price,created_at,image_url,description,condition,ebay_listing_id,shopify_variant_id&tenant_id=eq.${filters}&quantity=gt.0&order=created_at.asc&limit=5000`),
    rest(env, "GET", `/orders?select=id,order_status,created_at&tenant_id=eq.${filters}&order=created_at.desc&limit=1000`),
    rest(env, "GET", `/order_items?select=order_id,sku,unit_price,quantity,created_at&tenant_id=eq.${filters}&order=created_at.desc&limit=5000`),
    rest(env, "GET", `/item_followers?select=sku,state&tenant_id=eq.${filters}&state=eq.active&limit=5000`),
    rest(env, "GET", `/marketplace_listings?select=created_at,marketplace,products!inner(sku)&tenant_id=eq.${filters}&status=in.(active,posted)&limit=5000`),
  ]);
  const listedAtBySku = new Map();
  for (const row of listingRows || []) {
    const sku = String(row.products?.sku || "");
    if (!sku || !row.created_at) continue;
    const current = listedAtBySku.get(sku);
    if (!current || Date.parse(row.created_at) < Date.parse(current)) listedAtBySku.set(sku, row.created_at);
  }
  const candidates = (products || []).map((product) => {
    const listedAt = listedAtBySku.get(String(product.sku)) || (product.ebay_listing_id || product.shopify_variant_id ? product.created_at : null);
    return { ...product, listed: Boolean(listedAt), listed_at: listedAt };
  });
  return prepareShowItems({ products: candidates, orders: orders || [], orderItems: orderItems || [], followers: followers || [] });
}

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "POST") { res.setHeader("Allow", "GET, POST"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  const session = await requireSession(req, res);
  if (!session) return;

  if (req.method === "GET") {
    try {
      const [items, shows] = await Promise.all([
        getCandidates(session.tenantId),
        new WhatnotConnector().listShows({ tenantId: session.tenantId, status: "scheduled", limit: 50 }),
      ]);
      return res.status(200).json({ ok: true, items, shows: shows.map((show) => ({ id: String(show.id), title: String(show.title || "Whatnot show"), status: String(show.status || "scheduled"), scheduledStartAt: show.scheduled_start_at || null })) });
    } catch (error) {
      const status = error.statusCode === 401 || error.statusCode === 403 ? 409 : error.statusCode || 502;
      return res.status(status).json({ ok: false, error: status === 409 ? "Connect Whatnot with read:shows access to use Show Prep." : "Could not load Show Prep data right now." });
    }
  }

  if (session.role !== "owner") return res.status(403).json({ ok: false, error: "Only the workspace owner can save a show run order." });
  const showId = String(req.body?.showId || "").trim().slice(0, 120);
  const showDate = normalizeShowDate(req.body?.showDate);
  const requestedSkus = Array.isArray(req.body?.skus) ? req.body.skus.map((sku) => String(sku).trim()).filter(Boolean).slice(0, 100) : [];
  if (!showId || !showDate || !requestedSkus.length || new Set(requestedSkus).size !== requestedSkus.length) return res.status(400).json({ ok: false, error: "Select a scheduled show, date, and a unique run order." });
  try {
    const connector = new WhatnotConnector();
    const show = await connector.getShow(showId, { tenantId: session.tenantId });
    if (!show?.id || !["scheduled", "live"].includes(String(show.status || "").toLowerCase())) return res.status(409).json({ ok: false, error: "That Whatnot show is not scheduled or live." });
    const candidates = await getCandidates(session.tenantId);
    const bySku = new Map(candidates.map((item) => [item.sku, item]));
    const runOrder = requestedSkus.map((sku, index) => {
      const item = bySku.get(sku);
      if (!item) throw Object.assign(new Error("The run order includes an item that is no longer in eligible on-hand stock."), { statusCode: 409 });
      return { ...item, position: index + 1 };
    });
    const rows = await rest(process.env, "POST", "/whatnot_show_prep_runs?on_conflict=tenant_id,show_date,show_id", {
      tenant_id: session.tenantId,
      show_id: showId,
      show_title: String(show.title || "Whatnot show").slice(0, 200),
      show_date: showDate,
      state: "prepared",
      run_order: runOrder,
      prepared_by: session.userId,
      prepared_at: new Date().toISOString(),
      reconciled_at: null,
    }, { Prefer: "resolution=merge-duplicates,return=representation" });
    const row = Array.isArray(rows) ? rows[0] : rows;
    return res.status(200).json({ ok: true, runId: row?.id || null, showId, showTitle: String(show.title || "Whatnot show"), showDate, runOrder });
  } catch (error) {
    return res.status(error.statusCode || 502).json({ ok: false, error: error.statusCode === 409 ? error.message : "Could not save the Show Prep run order." });
  }
}
