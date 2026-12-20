"use strict";
const crypto = require("node:crypto");
const { send } = require("./platforms");
const { money, paidOrder } = require("./brain");
const { orderUtm } = require("../saleAttribution");
const { orderHasOptOut } = require("../repeatBuyerEngine");
function verify(raw, headers, secret, now = Date.now()) {
  const t = headers["x-ads-time"],
    sig = headers["x-ads-signature"];
  if (
    !secret ||
    secret.length < 32 ||
    !/^\d{10}$/.test(t) ||
    Math.abs(now / 1000 - t) > 300 ||
    typeof sig !== "string" ||
    !/^[a-f0-9]{64}$/.test(sig)
  )
    return false;
  const expected = crypto.createHmac("sha256", secret).update(`${t}.`).update(raw).digest("hex");
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(sig));
}
function eventRow(event, c) {
  const { id, type, ref, orderId } = event;
  const sale = ["sale", "conversion"].includes(type);
  if (
    !["sale", "conversion", "metrics", "click"].includes(type) ||
    ![c.plan.ref, ...c.plan.ads.map((a) => a.ref)].includes(ref)
  )
    return null;
  const key = sale ? orderId : id;
  if (typeof key !== "string" || !key.trim() || key.length > 150) return null;
  const clicks = type === "click" ? 1 : (event.clicks ?? 0),
    impressions = event.impressions ?? 0,
    spend = event.spend ?? 0;
  if (
    ![clicks, impressions].every((x) => Number.isSafeInteger(x) && x >= 0 && x < 2 ** 31) ||
    !Number.isFinite(spend) ||
    spend < 0
  )
    return null;
  const { price, margin } = c.plan.item;
  const units = event.units ?? 1,
    value = event.value ?? price * units;
  if (!Number.isSafeInteger(units) || units < 1) return null;
  if (sale && (!Number.isFinite(value) || value < 0)) return null;
  return {
    campaign_id: c.id,
    ref,
    event_key: sale ? `sale:${key}` : `${c.plan.platform}:${key}`,
    clicks,
    impressions,
    spend: money(spend),
    sales: sale ? 1 : 0,
    margin: sale && margin != null ? money(value - (price - margin) * units) : 0,
  };
}
function fromOrder(o, rows = []) {
  if (!paidOrder(o)) return null;
  const raw = o.raw_data || {},
    ref = o.ads_ref || raw.ref || raw.utm_content || orderUtm(o)?.campaign;
  if (!ref) return null;
  const c = rows.find((c) => c.plan.ref === ref || c.plan.ads.some((a) => a.ref === ref));
  const line = o.order_items?.find((i) => i.sku === c?.plan.item.sku);
  if (o.order_items?.length && !line) return null;
  const units = Number(line?.quantity || 1);
  const value = line?.subtotal ?? (line?.unit_price != null ? line.unit_price * units : o.total_price);
  return {
    type: "sale",
    ref,
    units,
    value: value == null ? undefined : Number(value),
    orderId: String(o.marketplace_order_id || o.id),
    consent: raw.ads_consent === true && !orderHasOptOut(o),
    email: o.buyer_email,
    gclid: raw.gclid,
    soldAt: o.sold_at || o.created_at,
  };
}
const digest = (email) => crypto.createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
function seeds(orders) {
  const blocked = new Set(),
    buyers = new Map();
  for (const o of orders) {
    if (!o.buyer_email) continue;
    const key = digest(o.buyer_email);
    if (orderHasOptOut(o) || o.raw_data?.ads_consent !== true) blocked.add(key);
    if (!paidOrder(o)) continue;
    if (!buyers.has(key)) buyers.set(key, new Set());
    buyers.get(key).add(o.marketplace_order_id || o.id);
  }
  return [...buyers].filter(([key, orders]) => !blocked.has(key) && orders.size >= 2).map(([key]) => [key]);
}
async function relay(event, p, e = process.env, request = fetch) {
  if (event.consent !== true || event.type !== "sale") return;
  const value = event.value ?? p.item.price * (event.units ?? 1),
    at = new Date(event.soldAt || Date.now());
  const deliveries = [];
  if (e.META_PIXEL_ID && event.email)
    deliveries.push(
      send(
        "meta",
        `${e.META_PIXEL_ID}/events`,
        {
          data: [
            {
              event_name: "Purchase",
              event_time: Math.floor(+at / 1000),
              event_id: event.orderId,
              event_source_url: p.url,
              action_source: "website",
              user_data: { em: [digest(event.email)] },
              custom_data: { value, currency: "USD" },
            },
          ],
        },
        e,
        request,
      ),
    );
  if (e.GOOGLE_CONVERSION_ACTION && event.gclid)
    deliveries.push(
      send(
        "google",
        ":uploadClickConversions",
        {
          partialFailure: true,
          conversions: [
            {
              conversionAction: `customers/${e.GOOGLE_ADS_ACCOUNT}/conversionActions/${e.GOOGLE_CONVERSION_ACTION}`,
              orderId: event.orderId,
              gclid: event.gclid,
              conversionDateTime: at.toISOString().slice(0, 19).replace("T", " ") + "+00:00",
              conversionValue: value,
              currencyCode: "USD",
            },
          ],
        },
        e,
        request,
      ),
    );
  await Promise.all(deliveries);
  return deliveries.length > 0;
}
function checkout(params, body, codes, { subscription = true } = {}) {
  const code = String(body.discount || body.referral || "")
    .trim()
    .toUpperCase();
  if (subscription && code === "BOSSFRIEND") params.set("subscription_data[trial_period_days]", "44");
  else if (code) {
    if (!Object.hasOwn(codes, code) || !/^promo_[a-zA-Z0-9]+$/.test(codes[code])) return false;
    params.set("discounts[0][promotion_code]", codes[code]);
  }
  for (const [key, value] of Object.entries({
    code,
    ref: body.ref,
    utm_campaign: body.utm_campaign,
    utm_source: body.utm_source,
    utm_medium: body.utm_medium,
    utm_content: body.utm_content,
  })) {
    if (!value) continue;
    if (!/^[\w.-]{1,80}$/.test(value)) return false;
    params.set(`metadata[${key}]`, value);
    if (subscription) params.set(`subscription_data[metadata][${key}]`, value);
  }
  return true;
}
module.exports = { checkout, seeds, relay, fromOrder, eventRow, verify };
