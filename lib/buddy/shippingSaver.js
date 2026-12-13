"use strict";
// lib/buddy/shippingSaver.js
// Shipping saver: for each paid sold order that has not shipped yet, propose the
// cheapest label option among the carriers this account actually bought labels
// from, and show the saving. Prices come only from the seller's own eBay
// Finances SHIPPING_LABEL transactions — never a published rate table, and
// nothing here buys a label. Approving a plan only marks it reviewed.
const { paidOrder } = require("../ads/brain");
const { pages } = require("./listingReview");
const { buddyLiveHref } = require("../readOnlyFeed");

const FINANCES_PATH = "/sell/finances/v1/transaction";
const MAX_LABEL_PAGES = 12;
const LABEL_PAGE_LIMIT = 200;
const LABEL_LOOKBACK_DAYS = 120;

const round2 = (n) => Math.round(n * 100) / 100;
const usd = (n) => `$${n.toFixed(2)}`;

/** Whole-pound weight bucket; every real label covers at least one pound. */
function bucketLb(weight) {
  const n = Number(weight);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.max(1, Math.ceil(n - 1e-9));
}

/** Order weight from the catalog. Unknown weight on any line means unknown. */
function orderWeight(order, productBySku) {
  let total = 0;
  const lines = order.order_items || [];
  if (!lines.length) return null;
  for (const line of lines) {
    const product = productBySku.get(line.sku || line.product_sku);
    const weight = Number(product?.weight_lb);
    if (!Number.isFinite(weight) || weight <= 0) return null;
    total += weight * Math.max(1, Number(line.quantity) || 1);
  }
  return total;
}

/** What the buyer was charged for shipping, when every line ships at a flat catalog rate. */
function buyerPaidShipping(order, productBySku) {
  const lines = order.order_items || [];
  if (!lines.length) return null;
  let total = 0;
  for (const line of lines) {
    const product = productBySku.get(line.sku || line.product_sku);
    if (!product || product.shipping_type !== "flat" || !Number.isFinite(Number(product.shipping_cost)))
      return null;
    total += Number(product.shipping_cost) * Math.max(1, Number(line.quantity) || 1);
  }
  return round2(total);
}

/**
 * The seller's real label history, straight from eBay Finances. Only USD
 * SHIPPING_LABEL debit transactions with an order id count.
 */
async function fetchLabelPurchases({ token, base, request = fetch, since, env = process.env }) {
  if (!token) throw Error("eBay is not connected.");
  const host =
    base || (env.EBAY_ENVIRONMENT === "sandbox" ? "https://api.sandbox.ebay.com" : "https://api.ebay.com");
  const labels = [];
  const cutoff = Date.parse(since);
  for (let page = 0; page < MAX_LABEL_PAGES; page += 1) {
    const query = new URLSearchParams({
      filter: "transactionType:{SHIPPING_LABEL}",
      sort: "transactionDate",
      limit: String(LABEL_PAGE_LIMIT),
      offset: String(page * LABEL_PAGE_LIMIT),
    });
    const res = await request(`${host}${FINANCES_PATH}?${query}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(25000),
    });
    if (!res.ok) throw Error(`eBay Finances label history unavailable (HTTP ${res.status}).`);
    const body = await res.json();
    const rows = Array.isArray(body?.transactions) ? body.transactions : [];
    for (const row of rows) {
      const amount = Number(row?.amount?.value);
      const orderId = String(row?.orderId || "");
      const currency = String(row?.amount?.currency || "USD");
      if (row?.transactionType !== "SHIPPING_LABEL" || row?.bookingEntry !== "DEBIT") continue;
      if (!/^[\w-]{5,60}$/.test(orderId) || !Number.isFinite(amount) || amount <= 0 || currency !== "USD")
        continue;
      labels.push({ orderId, amount: round2(amount), transactionDate: String(row.transactionDate || "") });
    }
    if (rows.length < LABEL_PAGE_LIMIT) break;
    const oldest = rows.length ? Date.parse(rows[rows.length - 1]?.transactionDate || "") : NaN;
    if (Number.isFinite(cutoff) && Number.isFinite(oldest) && oldest < cutoff) break;
  }
  return labels;
}

/**
 * Cheapest actual label price per carrier and weight bucket. `orderMeta` maps
 * an eBay order id to the carrier recorded on the stored order and the
 * catalog weight of what shipped.
 */
function labelBook(labels, orderMeta) {
  const book = new Map();
  for (const label of labels || []) {
    const meta = orderMeta.get(label.orderId);
    const bucket = bucketLb(meta?.weightLb);
    const carrier = String(meta?.carrier || "").trim();
    if (!bucket || !carrier || !(label.amount > 0)) continue;
    const key = `${carrier.toLowerCase()}|${bucket}`;
    const prior = book.get(key);
    if (!prior || label.amount < prior.price)
      book.set(key, { carrier, weightLb: bucket, price: label.amount });
  }
  return book;
}

function planFor(order, productBySku, book) {
  const weight = orderWeight(order, productBySku);
  const bucket = bucketLb(weight);
  if (!bucket) return { skip: "unknown package weight" };
  const options = [...book.values()]
    .filter((o) => o.weightLb === bucket)
    .sort((a, b) => a.price - b.price || a.carrier.localeCompare(b.carrier));
  if (!options.length) return { skip: `no label bought yet for ${bucket} lb` };
  const cheapest = options[0];
  const paid = buyerPaidShipping(order, productBySku);
  const usual = options[options.length - 1].price;
  return {
    plan: {
      marketplace: "ebay",
      marketplaceOrderId: order.marketplace_order_id,
      weightLb: bucket,
      carrier: cheapest.carrier,
      labelCost: cheapest.price,
      buyerPaidShipping: paid,
      saving: paid == null ? null : round2(paid - cheapest.price),
      savingVsUsual: round2(usual - cheapest.price),
      estimated: true,
      options: options.map((o) => ({ carrier: o.carrier, price: o.price })),
      reason:
        `Cheapest label on record for ${bucket} lb is ${cheapest.carrier} at ${usd(cheapest.price)}` +
        (options.length > 1
          ? `; your other carrier${options.length === 2 ? " runs" : "s run"} ${options
              .slice(1)
              .map((o) => `${o.carrier} ${usd(o.price)}`)
              .join(", ")}.`
          : ".") +
        (paid != null
          ? ` The buyer paid ${usd(paid)} shipping, so the saving is ${usd(round2(paid - cheapest.price))}${paid - cheapest.price < 0 ? " (shipping does not cover the label)" : ""}.`
          : " Buyer-paid shipping is unknown for this order, so no saving is counted.") +
        ` Estimated from labels this account actually bought on eBay. Buy the label yourself in Seller Hub; Buddy never buys one.`,
    },
  };
}

/** Plans for paid, unshipped eBay orders, skipping ones already decided. */
function plans({ orders = [], products = [], labels = [], decided = new Set() }) {
  const productBySku = new Map(products.map((p) => [p.sku, p]));
  const shipped = new Map();
  for (const o of orders) {
    if (o.marketplace !== "ebay") continue;
    const id = String(o.marketplace_order_id || "");
    if (!id) continue;
    const weight = oWeightForBook(o, productBySku);
    if (o.tracking_number && String(o.carrier || "").trim() && weight)
      shipped.set(id, { carrier: o.carrier, weightLb: weight });
  }
  const book = labelBook(labels, shipped);
  const out = [];
  for (const o of orders) {
    if (o.marketplace !== "ebay" || !paidOrder(o) || o.tracking_number) continue;
    const id = String(o.marketplace_order_id || "");
    if (!id || decided.has(id)) continue;
    const { plan, skip } = planFor(o, productBySku, book);
    if (skip) out.push({ skipped: true, marketplaceOrderId: id, reason: skip });
    else out.push({ plan });
  }
  return { plans: out.filter((r) => r.plan), skipped: out.filter((r) => r.skipped), book };
}

// Weight of what an order shipped as, from catalog weights.
function oWeightForBook(order, productBySku) {
  const weight = orderWeight(order, productBySku);
  return weight == null ? null : bucketLb(weight);
}

async function result(query) {
  const { data, error } = await query;
  if (error) throw Error("Shipping saver storage unavailable");
  return data;
}

/** Today's stored plans for an outside screen. */
async function snapshot(db, owner, date) {
  const rows = await result(
    db
      .from("shipping_plans")
      .select("id,state,plan,run_date")
      .eq("tenant_id", owner)
      .eq("run_date", date)
      .order("id"),
  );
  return {
    date,
    href: buddyLiveHref(),
    items: rows.map(({ id, state, plan, run_date: _, ...fields }) => ({ id, state, ...fields })),
  };
}

async function review(db, owner, date, orders, { token, request, base } = {}) {
  const [products, decidedRows] = await Promise.all([
    pages(() =>
      db
        .from("products")
        .select("sku,weight_lb,shipping_type,shipping_cost")
        .eq("tenant_id", owner)
        .order("id"),
    ),
    result(
      db
        .from("shipping_plans")
        .select("marketplace_order_id,state")
        .eq("tenant_id", owner)
        .neq("state", "pending"),
    ),
  ]);
  let labels = [];
  let note = "";
  try {
    labels = await fetchLabelPurchases({
      token,
      request,
      base,
      since: new Date(Date.now() - LABEL_LOOKBACK_DAYS * 86400000).toISOString(),
    });
  } catch {
    note = " eBay label history unavailable; reconnect eBay with the Finances scope.";
  }
  const decided = new Set((decidedRows || []).map((r) => r.marketplace_order_id));
  const { plans: found, skipped } = plans({
    orders: orders || [],
    products: products || [],
    labels,
    decided,
  });
  if (found.length)
    await result(
      db.from("shipping_plans").upsert(
        found.map(({ plan }) => ({
          tenant_id: owner,
          run_date: date,
          marketplace_order_id: plan.marketplaceOrderId,
          plan,
        })),
        { onConflict: "tenant_id,run_date,marketplace_order_id", ignoreDuplicates: true },
      ),
    );
  const cheapest = found.reduce((sum, r) => sum + r.plan.labelCost, 0);
  const saved = found.reduce((sum, r) => sum + (r.plan.saving ?? 0), 0);
  return {
    detail:
      `${(orders || []).length} recent orders checked; ${found.length} unshipped order${found.length === 1 ? "" : "s"} with a cheapest-label plan` +
      (found.length
        ? ` (about ${usd(cheapest)} in labels, ${usd(saved)} saving versus collected shipping)`
        : "") +
      `. ${skipped.length} skipped (${skipped.map((s) => s.reason).join("; ") || "none"}). Labels are bought by you, never by Buddy.` +
      note,
    approvals: found.length
      ? [
          {
            type: "shipping_saver",
            title: "Shipping saver",
            summary: `Review ${found.length} label plans. Nothing is bought.`,
            href: "/buddy-live#shipping",
          },
        ]
      : [],
  };
}

async function decide(db, owner, date, id, approve) {
  return {
    state: await result(
      db.rpc("decide_shipping", { t: owner, d: date, plan_id: id, approve: approve === true }),
    ),
  };
}

module.exports = {
  bucketLb,
  buyerPaidShipping,
  decide,
  fetchLabelPurchases,
  labelBook,
  oWeightForBook,
  orderWeight,
  plans,
  review,
  snapshot,
};
