"use strict";
// lib/buddy/shippingSaver.js
// Shipping saver: for each paid sold order that has not shipped yet, get REAL
// rates for the order's address and parcel from Shippo (every carrier account
// the seller has active — USPS, UPS, FedEx, DHL), pick the cheapest that meets
// eBay's delivery promise, and show the saving against the labels this account
// historically bought on eBay (eBay Finances SHIPPING_LABEL rows). Approving
// buys the chosen rate through lib/buddy/labelBuyer.js — only on the owner's
// explicit tap. Without Shippo configured the step falls back to the eBay
// label book alone (estimates, nothing buyable).
const { paidOrder } = require("../ads/brain");
const { pages } = require("./listingReview");
const { buddyLiveHref } = require("../readOnlyFeed");
const shippo = require("../shippo");

const FINANCES_PATH = "/sell/finances/v1/transaction";
const MAX_LABEL_PAGES = 12;
const LABEL_PAGE_LIMIT = 200;
const LABEL_LOOKBACK_DAYS = 120;
const MAX_SHIPPO_SHIPMENTS = 20;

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

/**
 * The parcel for an order, from the catalog. Every line needs weight AND box
 * dimensions; several different SKUs on one order cannot be priced honestly
 * as one parcel, so the owner packs those by hand (or tells Buddy one box).
 */
function parcelFor(order, productBySku) {
  const lines = order.order_items || [];
  if (!lines.length) return { skip: "no items on the order record" };
  const skus = new Set(lines.map((line) => String(line.sku || line.product_sku || "")));
  if (skus.size > 1)
    return { skip: "several different items — pack it yourself or tell Buddy one box size for the order" };
  let weight = 0;
  const first = lines[0];
  const product = productBySku.get(first.sku || first.product_sku);
  if (!product) return { skip: `no saved item for ${first.sku || first.product_sku}` };
  const dims = {
    lengthIn: Number(product.length_in),
    widthIn: Number(product.width_in),
    heightIn: Number(product.height_in),
  };
  const packed = [dims.lengthIn, dims.widthIn, dims.heightIn].every((n) => Number.isFinite(n) && n > 0);
  const weightLb = orderWeight(order, productBySku);
  if (!packed || !weightLb) {
    const missing = [!weightLb ? "weight" : null, !packed ? "box size" : null].filter(Boolean).join(" and ");
    return { skip: `${missing} missing for ${product.sku} — tell Buddy "set parcel ${product.sku}"` };
  }
  return { parcel: { weightLb, ...dims } };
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
        ` Estimated from labels this account actually bought on eBay. This one is an estimate, not a buyable rate — connect Shippo to get real buyable rates.`,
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

/** Cheapest eBay label on record for the parcel's weight bucket, any carrier. */
function ebayBookPrice(book, weightLb) {
  const bucket = bucketLb(weightLb);
  const prices = [...book.values()].filter((o) => o.weightLb === bucket).map((o) => o.price);
  return prices.length ? Math.min(...prices) : null;
}

const dims = (parcel) => `${parcel.lengthIn}×${parcel.widthIn}×${parcel.heightIn} in`;

/** A plan around a real Shippo rate — buyable on the owner's tap. */
function shippoPlanFor(order, parcel, promiseDate, productBySku, book, shipment, picked) {
  const paid = buyerPaidShipping(order, productBySku);
  const rate = picked.rate;
  const ebayPrice = ebayBookPrice(book, parcel.weightLb);
  const savingVsEbay = ebayPrice == null ? null : round2(ebayPrice - rate.amount);
  const promise = picked.promiseKnown
    ? `eBay wants it delivered by ${promiseDate}.`
    : "eBay gave no delivery promise on this order, so the cheapest rate is shown.";
  const late =
    picked.promiseKnown && picked.lateOptions
      ? ` ${picked.lateOptions} cheaper option${picked.lateOptions === 1 ? "" : "s"} ${picked.lateOptions === 1 ? "arrives" : "arrive"} too late.`
      : "";
  return {
    marketplace: "ebay",
    marketplaceOrderId: order.marketplace_order_id,
    destination: [order.ship_address_city, order.ship_address_state].filter(Boolean).join(", ") || null,
    parcel: {
      weightLb: Math.round(Number(parcel.weightLb) * 100) / 100,
      lengthIn: parcel.lengthIn,
      widthIn: parcel.widthIn,
      heightIn: parcel.heightIn,
    },
    carrier: rate.provider,
    rateService: rate.service,
    rateId: rate.id,
    rateDays: rate.days,
    labelCost: rate.amount,
    buyerPaidShipping: paid,
    saving: paid == null ? null : round2(paid - rate.amount),
    savingVsEbay,
    promiseDate: picked.promiseKnown ? promiseDate : null,
    estimated: false,
    shippoShipmentId: shipment.shipmentId,
    options: shipment.rates
      .slice(0, 4)
      .map((r) => ({ provider: r.provider, service: r.service, amount: r.amount, days: r.days })),
    reason:
      `${rate.provider}${rate.service ? ` ${rate.service}` : ""} ${usd(rate.amount)} real rate for ${dims(parcel)}` +
      `, ${rate.days === 1 ? "1 day" : `${rate.days} days`} in transit. ${promise}${late}` +
      (paid != null
        ? ` The buyer paid ${usd(paid)} shipping, so shipping nets ${usd(round2(paid - rate.amount))}${paid - rate.amount < 0 ? " (shipping does not cover the label)" : ""}.`
        : " Buyer-paid shipping is unknown for this order, so no net is counted.") +
      (ebayPrice != null
        ? ` ${savingVsEbay >= 0 ? "Saves" : "COSTS"} ${usd(Math.abs(savingVsEbay))} against the cheapest eBay label on record for this weight.`
        : " No eBay label on record for this weight yet, so there is no eBay comparison.") +
      ` Approving buys this label with Shippo, uploads the tracking to eBay and records the cost on the order. Declining keeps it manual.`,
  };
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

async function review(
  db,
  owner,
  date,
  orders,
  { token, request, base, shippoToken: givenShippoToken, shippoRequest, env = process.env, now } = {},
) {
  // The Morning Run passes no Shippo token, so fall back to the saved setting.
  const shippoToken = givenShippoToken ?? env.SHIPPO_API_TOKEN;
  // Listing health (products, with weight and box size) is the foundation of
  // every plan this step makes. If the products table cannot be read — e.g.
  // the listing health migration hasn't been applied — skip this run with
  // plain words instead of crashing, and buy nothing.
  let products;
  try {
    products = await pages(() =>
      db
        .from("products")
        .select("sku,weight_lb,length_in,width_in,height_in,shipping_type,shipping_cost")
        .eq("tenant_id", owner)
        .order("id"),
    );
  } catch {
    return {
      status: "skipped",
      detail:
        "Listing health data is unavailable — the products table could not be read (check the listing health migration). The shipping saver skips this run and buys nothing until the products table can be read again.",
    };
  }
  const decidedRows = await result(
    db
      .from("shipping_plans")
      .select("marketplace_order_id,state")
      .eq("tenant_id", owner)
      .neq("state", "pending"),
  );
  const liveRates = Boolean(shippoToken && shippo.senderAddress(env));
  let labels = [];
  const notes = [];
  try {
    labels = await fetchLabelPurchases({
      token,
      request,
      base,
      since: new Date(Date.now() - LABEL_LOOKBACK_DAYS * 86400000).toISOString(),
    });
  } catch {
    notes.push(
      liveRates
        ? "eBay label history unavailable, so there is no eBay comparison this run"
        : "eBay label history unavailable; reconnect eBay with the Finances scope",
    );
  }
  if (!liveRates)
    notes.push(
      !shippoToken
        ? "Shippo is not connected, so these are estimates from your own eBay labels — connect Shippo for buyable rates"
        : "set SHIPPO_ADDRESS_FROM so Shippo can price from your pickup address",
    );
  const decided = new Set((decidedRows || []).map((r) => r.marketplace_order_id));
  const book = labelBook(labels, bookMeta(orders || [], products || []));
  const candidates = (orders || []).filter(
    (o) =>
      o.marketplace === "ebay" &&
      paidOrder(o) &&
      !o.tracking_number &&
      String(o.marketplace_order_id || "") &&
      !decided.has(String(o.marketplace_order_id)),
  );
  let found = [];
  let skipped = [];
  if (liveRates) {
    const productBySku = new Map((products || []).map((p) => [p.sku, p]));
    let shipments = 0;
    for (const order of candidates) {
      if (shipments >= MAX_SHIPPO_SHIPMENTS) {
        skipped.push({
          marketplaceOrderId: String(order.marketplace_order_id),
          reason: "daily Shippo rate limit reached; the rest run tomorrow",
        });
        continue;
      }
      const parcel = parcelFor(order, productBySku);
      if (parcel.skip) {
        skipped.push({ marketplaceOrderId: String(order.marketplace_order_id), reason: parcel.skip });
        continue;
      }
      const addressTo = shippo.addressToFromOrder(order);
      if (!addressTo) {
        skipped.push({
          marketplaceOrderId: String(order.marketplace_order_id),
          reason: "the order's shipping address is missing in the order record",
        });
        continue;
      }
      shipments += 1;
      try {
        const shipment = await shippo.createShipment({
          token: shippoToken,
          addressFrom: shippo.senderAddress(env),
          addressTo,
          parcel: parcel.parcel,
          request: shippoRequest,
        });
        if (!shipment.rates.length) {
          skipped.push({
            marketplaceOrderId: String(order.marketplace_order_id),
            reason: "Shippo returned no USD rates for this parcel",
          });
          continue;
        }
        const promiseDate = orderPromiseDate(order);
        const picked = shippo.pickRate(shipment.rates, {
          maxDeliveryDate: promiseDate,
          now: now ?? Date.now(),
        });
        found.push({
          plan: shippoPlanFor(order, parcel.parcel, promiseDate, productBySku, book, shipment, picked),
        });
      } catch (error) {
        skipped.push({
          marketplaceOrderId: String(order.marketplace_order_id),
          reason: `Shippo rates unavailable: ${String(error?.message || error).slice(0, 80)}`,
        });
      }
    }
  } else {
    ({ plans: found, skipped } = plans({
      orders: orders || [],
      products: products || [],
      labels,
      decided,
    }));
  }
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
  const versus = found.reduce((sum, r) => sum + (r.plan.savingVsEbay ?? 0), 0);
  return {
    detail:
      `${(orders || []).length} recent orders checked; ${found.length} unshipped order${found.length === 1 ? "" : "s"} with a ${liveRates ? "label" : "cheapest-label"} plan` +
      (found.length
        ? liveRates
          ? ` (about ${usd(cheapest)} in Shippo labels, ${usd(saved)} shipping net, ${versus >= 0 ? usd(versus) : `COSTING ${usd(-versus)}`} against the eBay labels on record)`
          : ` (about ${usd(cheapest)} in labels, ${usd(saved)} saving versus collected shipping)`
        : "") +
      `. ${skipped.length} skipped (${skipped.map((s) => s.reason).join("; ") || "none"}). ` +
      (liveRates
        ? "Approving a plan buys that label with Shippo and uploads tracking — nothing is bought without your yes."
        : "Labels are bought by you, never by Buddy.") +
      (notes.length ? ` Note: ${notes.join("; ")}.` : ""),
    approvals: found.length
      ? [
          {
            type: "shipping_saver",
            title: "Shipping saver",
            summary: liveRates
              ? `Review ${found.length} label plans. Approving buys the chosen label via Shippo.`
              : `Review ${found.length} label plans. Nothing is bought.`,
            href: "/buddy-live#shipping",
          },
        ]
      : [],
  };
}

/** eBay's delivery promise for the order, when the order record has one. */
function orderPromiseDate(order) {
  const raw = order.raw_data && typeof order.raw_data === "object" ? order.raw_data : {};
  const candidates = [
    order.max_estimated_delivery_date,
    raw.MaxEstimatedDeliveryDate,
    raw.maxEstimatedDeliveryDate,
    raw.shipByDate,
    order.ship_by,
  ];
  for (const value of candidates) {
    const text = String(value ?? "").trim();
    if (text && Number.isFinite(Date.parse(text))) return text;
  }
  return null;
}

// Carrier + weight of what earlier orders actually shipped as, for the book.
function bookMeta(orders, products) {
  const productBySku = new Map(products.map((p) => [p.sku, p]));
  const meta = new Map();
  for (const o of orders) {
    if (o.marketplace !== "ebay") continue;
    const id = String(o.marketplace_order_id || "");
    if (!id) continue;
    const weight = oWeightForBook(o, productBySku);
    if (o.tracking_number && String(o.carrier || "").trim() && weight)
      meta.set(id, { carrier: o.carrier, weightLb: weight });
  }
  return meta;
}

async function decide(db, owner, date, id, approve, options = {}) {
  if (approve !== false) {
    const labelBuyer = require("./labelBuyer");
    return labelBuyer.approveAndBuy(db, owner, date, id, options);
  }
  const rows = await result(
    db
      .from("shipping_plans")
      .update({ state: "declined" })
      .eq("tenant_id", owner)
      .eq("id", id)
      .eq("state", "pending")
      .select("id,state"),
    "Shipping plan could not be decided",
  );
  if (!(rows || []).length) throw Error("Review plan");
  return { state: "declined" };
}

module.exports = {
  bucketLb,
  bookMeta,
  buyerPaidShipping,
  decide,
  ebayBookPrice,
  fetchLabelPurchases,
  labelBook,
  oWeightForBook,
  orderPromiseDate,
  orderWeight,
  parcelFor,
  plans,
  review,
  shippoPlanFor,
  snapshot,
};
