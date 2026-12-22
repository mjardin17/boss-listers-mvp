"use strict";
// lib/buddy/labelBuyer.js
// The owner taps approve — exactly once, deliberately. This module claims the
// stored plan so a double tap cannot buy twice, buys the chosen Shippo rate,
// uploads the tracking number to the eBay order, and records the label cost on
// the order lines so profit math uses the real postage. A failed purchase is
// stored as `failed` with the reason and can be approved again; a purchased
// plan is never bought twice.
const shippo = require("../shippo");
const { waitsToShip } = require("../ads/brain");
const { tradingHeaders, parseTradingResponse } = require("../ebayBestOffers");

const round2 = (n) => Math.round(n * 100) / 100;
const usd = (n) => `$${n.toFixed(2)}`;

const EBAY_CARRIERS = { usps: "USPS", ups: "UPS", fedex: "FedEx", dhl: "DHL" };
const ebayCarrier = (provider) => {
  const key = Object.keys(EBAY_CARRIERS).find((k) =>
    String(provider || "")
      .toLowerCase()
      .startsWith(k),
  );
  return key ? EBAY_CARRIERS[key] : String(provider || "Other").slice(0, 24);
};

async function result(query, what = "Shipping storage unavailable") {
  const { data, error } = await query;
  if (error) throw Error(what);
  return data;
}

/** Marks the plan `buying` only from an expecting state, so one tap wins. */
async function claim(db, owner, id, fromStates) {
  const rows = await result(
    db
      .from("shipping_plans")
      .update({ state: "buying" })
      .eq("tenant_id", owner)
      .eq("id", id)
      .in("state", fromStates)
      .select("id,state,plan"),
    "Shipping plan could not be claimed",
  );
  return (rows || [])[0] || null;
}

async function readPlan(db, owner, id) {
  const rows = await result(
    db.from("shipping_plans").select("id,state,plan,run_date").eq("tenant_id", owner).eq("id", id),
    "Shipping plan could not be read",
  );
  return (rows || [])[0] || null;
}

async function markFailed(db, owner, id, message) {
  const row = await readPlan(db, owner, id);
  const plan = { ...(row?.plan || {}), shippo: { ...(row?.plan?.shippo || {}), error: message } };
  await result(
    db
      .from("shipping_plans")
      .update({ state: "failed", plan })
      .eq("tenant_id", owner)
      .eq("id", id)
      .in("state", ["buying", "failed"]),
    "Shipping plan could not be updated",
  );
}

/** Today's committed label spend for the tenant. */
async function spentToday(db, owner, date) {
  const rows = await result(
    db.from("label_purchases").select("amount").eq("tenant_id", owner).eq("run_date", date),
    "Label ledger could not be read",
  );
  return (rows || []).reduce((sum, row) => sum + Number(row.amount || 0), 0);
}

async function capFor(db, owner) {
  const rows = await result(
    db.from("shipping_settings").select("daily_label_cap").eq("tenant_id", owner).maybeSingle(),
    "Shipping settings could not be read",
  );
  const cap = Number(rows?.daily_label_cap);
  return Number.isFinite(cap) && cap > 0 ? cap : null;
}

/** Marks shipped on eBay: tracking number + carrier on the real order. */
async function uploadTrackingToEbay({ orderId, trackingNumber, carrier, token, request }) {
  const xml =
    `<?xml version="1.0" encoding="utf-8"?><CompleteSaleRequest xmlns="urn:ebay:apis:eBLBaseComponents">` +
    `<OrderID>${orderId}</OrderID><Paid>true</Paid><Shipped>true</Shipped>` +
    `<Shipment><ShipmentTrackingNumber>${trackingNumber}</ShipmentTrackingNumber>` +
    `<ShippingCarrierUsed>${carrier}</ShippingCarrierUsed></Shipment></CompleteSaleRequest>`;
  const res = await request("https://api.ebay.com/ws/api.dll", {
    method: "POST",
    headers: tradingHeaders("CompleteSale", token),
    body: xml,
    signal: AbortSignal.timeout(30000),
  });
  parseTradingResponse(await res.text(), "CompleteSaleResponse");
}

/** The label cost lands on the order lines by quantity share. */
async function recordLabelCost(db, owner, orderId, amount) {
  const lines = await result(
    db.from("order_items").select("id,sku,quantity").eq("tenant_id", owner).eq("order_id", orderId),
    "Order lines could not be read",
  );
  const usable = (lines || []).filter((line) => Number(line.quantity) > 0);
  const units = usable.reduce((sum, line) => sum + Number(line.quantity), 0);
  if (!usable.length || !(units > 0)) return;
  let left = round2(amount);
  for (let index = 0; index < usable.length; index += 1) {
    const share =
      index === usable.length - 1 ? left : round2((amount * Number(usable[index].quantity)) / units);
    left = round2(left - share);
    await result(
      db
        .from("order_items")
        .update({ seller_shipping_cost: share })
        .eq("tenant_id", owner)
        .eq("id", usable[index].id),
      "Order line could not be updated",
    );
  }
}

/**
 * Approve = buy. End-to-end idempotent: a second tap on a purchased or
 * in-flight plan returns the stored outcome instead of buying again.
 */
async function approveAndBuy(db, owner, date, id, options = {}) {
  const { token, request = fetch, shippoRequest = fetch } = options;
  const shippoToken = options.shippoToken || process.env.SHIPPO_API_TOKEN;
  const row = await readPlan(db, owner, id);
  if (!row) throw Error("Review plan");
  const plan = row.plan || {};
  const alreadyBought = row.state === "purchased" || (row.state === "buying" && plan.shippo?.transactionId);
  if (alreadyBought) {
    const sh = plan.shippo || {};
    return {
      state: row.state,
      already: true,
      trackingNumber: sh.trackingNumber || null,
      message:
        `Already bought: ${sh.carrier || plan.carrier || "label"} at ${usd(Number(plan.labelCost) || 0)}` +
        (sh.trackingNumber ? `, tracking ${sh.trackingNumber}.` : ".") +
        " Nothing was bought again.",
    };
  }
  if (row.state === "declined" || row.state === "acknowledged") throw Error("Review plan");
  if (!shippoToken) {
    await markFailed(
      db,
      owner,
      id,
      "Shippo is not connected (SHIPPO_API_TOKEN missing); nothing was bought.",
    );
    return {
      state: "failed",
      message: "Shippo is not connected, so nothing was bought. Add SHIPPO_API_TOKEN and approve again.",
    };
  }
  const mine = await claim(db, owner, id, ["pending", "failed"]);
  if (!mine) {
    const current = await readPlan(db, owner, id);
    if (current?.state === "buying")
      return {
        state: "buying",
        message:
          "A purchase for this plan is already running; nothing was bought twice. Check back in a moment.",
      };
    if (current?.state === "purchased")
      return { state: "purchased", already: true, message: "Already bought; nothing was bought again." };
    throw Error("Review plan");
  }
  const rateId = String(plan.rateId || "");
  const amount = Number(plan.labelCost);
  if (!rateId || !(amount > 0)) {
    await markFailed(
      db,
      owner,
      id,
      "The stored plan has no live rate; rerun the morning run and approve the fresh plan.",
    );
    return {
      state: "failed",
      message: "The stored plan has no live rate. Rerun the morning run, then approve the fresh plan.",
    };
  }
  const cap = await capFor(db, owner);
  if (cap != null) {
    const spent = await spentToday(db, owner, date);
    if (round2(spent + amount) > cap) {
      await result(
        db
          .from("shipping_plans")
          .update({ state: "pending" })
          .eq("tenant_id", owner)
          .eq("id", id)
          .eq("state", "buying"),
        "Shipping plan could not be updated",
      );
      return {
        state: "pending",
        refused: "cap",
        message: `Daily label cap is ${usd(cap)} and ${usd(spent)} is already spent today; this ${usd(amount)} label would pass it. Nothing was bought. Raise the cap in Buddy and approve again.`,
      };
    }
  }
  const orderRows = await result(
    db
      .from("orders")
      .select("id,order_status,tracking_number,buyer_name,ship_address_line1,ship_address_city,ship_address_state")
      .eq("tenant_id", owner)
      .eq("marketplace", "ebay")
      .eq("marketplace_order_id", String(plan.marketplaceOrderId || "")),
    "The order could not be read",
  );
  const order = (orderRows || [])[0];
  if (!order) {
    await markFailed(db, owner, id, "The eBay order row is gone; nothing was bought.");
    return { state: "failed", message: "The eBay order row is missing, so nothing was bought." };
  }
  if (order.tracking_number) {
    await markFailed(db, owner, id, "The order already has tracking; nothing was bought.");
    return {
      state: "failed",
      message: `The order already carries tracking (${order.tracking_number}); nothing was bought.`,
    };
  }
  if (!waitsToShip(order)) {
    await markFailed(db, owner, id, `The order is ${order.order_status}; nothing was bought.`);
    return { state: "failed", message: `This order is already marked ${order.order_status}, so no label was bought.` };
  }
  let transaction;
  try {
    transaction = await shippo.buyLabel({ token: shippoToken, rateId, request: shippoRequest });
  } catch (error) {
    const message = String(error?.message || error).slice(0, 300);
    await markFailed(db, owner, id, message);
    return { state: "failed", message: `The Shippo purchase failed and nothing was recorded: ${message}` };
  }
  const trackingNumber = transaction.trackingNumber || "";
  const carrier = ebayCarrier(plan.carrier);
  const shippoInfo = {
    transactionId: transaction.transactionId,
    status: transaction.status,
    trackingNumber,
    trackingUrl: transaction.trackingUrl || null,
    labelUrl: transaction.labelUrl || null,
    carrier: plan.carrier,
    amount,
    purchasedAt: new Date().toISOString(),
  };
  let trackingUploadError = null;
  if (token && trackingNumber) {
    try {
      await uploadTrackingToEbay({
        orderId: plan.marketplaceOrderId,
        trackingNumber,
        carrier,
        token,
        request,
      });
    } catch (error) {
      trackingUploadError = String(error?.message || error).slice(0, 200);
      shippoInfo.trackingUploadError = trackingUploadError;
    }
  } else if (!token) {
    trackingUploadError = "eBay is not connected; tracking was not uploaded.";
    shippoInfo.trackingUploadError = trackingUploadError;
  }
  await result(
    db
      .from("shipping_plans")
      .update({ state: "purchased", plan: { ...plan, shippo: shippoInfo } })
      .eq("tenant_id", owner)
      .eq("id", id),
    "Shipping plan could not be updated",
  );
  await result(
    db.from("label_purchases").upsert(
      {
        tenant_id: owner,
        plan_id: id,
        marketplace_order_id: String(plan.marketplaceOrderId || ""),
        transaction_id: transaction.transactionId,
        carrier: plan.carrier,
        amount,
        tracking_number: trackingNumber || null,
        run_date: date,
      },
      { onConflict: "transaction_id", ignoreDuplicates: true },
    ),
    "The label ledger could not be written",
  );
  if (trackingNumber) {
    await result(
      db
        .from("orders")
        .update({
          tracking_number: trackingNumber,
          carrier,
          order_status: "shipped",
          shipped_at: new Date().toISOString(),
        })
        .eq("tenant_id", owner)
        .eq("id", order.id),
      "The order could not be updated",
    );
  }
  await recordLabelCost(db, owner, order.id, amount);
  const comparison =
    plan.savingVsEbay == null
      ? ""
      : ` That is ${usd(plan.savingVsEbay)} ${plan.savingVsEbay >= 0 ? "less than" : "MORE than"} the same eBay label on record.`;
  return {
    state: "purchased",
    trackingNumber: trackingNumber || null,
    message:
      `Label bought via Shippo: ${plan.carrier} ${plan.rateService ? `${plan.rateService} ` : ""}${usd(amount)}` +
      (trackingNumber ? `, tracking ${trackingNumber}, uploaded to the eBay order` : "") +
      `; ${usd(amount)} recorded on the order lines for profit.` +
      comparison +
      (trackingUploadError ? ` Tracking upload failed (${trackingUploadError}) — add it in Seller Hub.` : ""),
  };
}

module.exports = {
  approveAndBuy,
  claim,
  ebayCarrier,
  markFailed,
  recordLabelCost,
  spentToday,
  uploadTrackingToEbay,
};
