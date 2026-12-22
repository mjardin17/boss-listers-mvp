"use strict";
const { checkout } = require("./tracking");
const { STORE_URL } = require("../myStore");

// Neither the price nor the discount amount nor UTM source comes from the shopper.
async function sessionParams(product, input, findCampaign, env = process.env) {
  const units = Number(input.quantity ?? 1);
  if (
    !Number.isSafeInteger(units) ||
    units < 1 ||
    units > 99 ||
    !product?.published ||
    product.status !== "active" ||
    !(Number(product.quantity) - Number(product.reserved_quantity || 0) >= units) ||
    !product.image_url ||
    !product.sku
  )
    return null;
  const cents = Math.round(Number(product.price) * 100);
  if (!(cents > 0 && Number.isSafeInteger(cents))) return null;
  const origin = new URL(env.OUTPOST_ORIGIN || STORE_URL).origin;
  const params = new URLSearchParams({
    mode: "payment",
    success_url: `${origin}/?checkout=success`,
    cancel_url: `${origin}/product/${encodeURIComponent(product.slug || product.sku)}?checkout=cancelled`,
    "line_items[0][price_data][currency]": "usd",
    "line_items[0][price_data][unit_amount]": String(cents),
    "line_items[0][price_data][product_data][name]": product.title,
    "line_items[0][quantity]": String(units),
    "metadata[store]": "jardins-outpost",
    "metadata[sku]": product.sku,
    "metadata[units]": String(units),
    "shipping_address_collection[allowed_countries][0]": "US",
  });
  if (env.OUTPOST_SHIPPING_RATE) params.set("shipping_options[0][shipping_rate]", env.OUTPOST_SHIPPING_RATE);
  else {
    const shipping =
      product.shipping_type === "free"
        ? 0
        : product.shipping_type === "flat" && product.shipping_cost != null
          ? Math.round(Number(product.shipping_cost) * 100) * units
          : NaN;
    if (!Number.isSafeInteger(shipping) || shipping < 0) return null;
    const prefix = "shipping_options[0][shipping_rate_data]";
    params.set(`${prefix}[type]`, "fixed_amount");
    params.set(`${prefix}[display_name]`, "US shipping");
    params.set(`${prefix}[fixed_amount][amount]`, String(shipping));
    params.set(`${prefix}[fixed_amount][currency]`, "usd");
  }
  if (env.OUTPOST_AUTOMATIC_TAX === "YES") params.set("automatic_tax[enabled]", "true");
  const codes = JSON.parse(env.ADS_STRIPE_CODES || "{}");
  const refs = JSON.parse(env.ADS_CODE_REFS || "{}");
  if ([input.code, input.referral, input.discount].filter(Boolean).length > 1) return null;
  const code = String(input.discount || input.referral || input.code || "")
    .trim()
    .toUpperCase();
  if (code && !/^[A-Z0-9_.-]{1,80}$/.test(code)) return null;
  const direct = /^[A-F0-9]{20}$/.test(code);
  const ref = String(
    Object.hasOwn(refs, code)
      ? refs[code]
      : direct
        ? code
        : input.ref || input.utm_content || input.utm_campaign || "",
  ).toLowerCase();
  const fields = {};
  if (!code && ref && Object.hasOwn(codes, ref.toUpperCase())) fields.discount = ref.toUpperCase();
  if (ref) {
    if (!/^[a-f0-9]{20}$/.test(ref)) return null;
    const campaign = await findCampaign(ref);
    const plan = campaign?.plan;
    if (
      !["active", "paused", "success", "partial", "referral"].includes(campaign?.status) ||
      plan?.item?.sku !== product.sku
    )
      return null;
    const ad = plan.ads.find((a) => a.ref === ref);
    if (!ad && plan.ref !== ref) return null;
    const tags = new URL(ad?.url || plan.url).searchParams;
    Object.assign(fields, {
      ref,
      utm_content: ref,
      utm_campaign: plan.ref,
      utm_source: tags.get("utm_source"),
      utm_medium: tags.get("utm_medium"),
    });
    // A generated influencer reference can be entered without a tracked link.
    if (direct && !Object.hasOwn(codes, code) && campaign.status !== "referral") return null;
  }
  if (code && !Object.hasOwn(codes, code) && (direct || Object.hasOwn(refs, code)) && ref)
    params.set("metadata[code]", code);
  else if (code) fields.discount = code;
  return checkout(params, fields, codes, { subscription: false }) ? params : null;
}

// A checkout redirect isn't a sale. Only Stripe's verified payment confirmation
// can supply these values. Shipping/tax must not inflate the ad contribution.
function paidOrder(event, live) {
  const s = event?.data?.object,
    m = s?.metadata;
  if (
    !["checkout.session.completed", "checkout.session.async_payment_succeeded"].includes(event?.type) ||
    s?.mode !== "payment" ||
    s?.payment_status !== "paid" ||
    s.livemode !== live ||
    s.currency !== "usd" ||
    m?.store !== "jardins-outpost"
  )
    return null;
  const units = Number(m.units),
    discount = s.total_details?.amount_discount ?? 0;
  if (
    !m.sku ||
    !s.id ||
    !Number.isSafeInteger(units) ||
    units < 1 ||
    ![s.amount_subtotal, discount, s.amount_total].every((x) => Number.isSafeInteger(x) && x >= 0) ||
    discount > s.amount_subtotal
  )
    throw Error("Invalid paid checkout");
  const ship = s.collected_information?.shipping_details || s.shipping_details;
  return {
    id: s.id,
    sku: m.sku,
    units,
    subtotal: (s.amount_subtotal - discount) / 100,
    total: s.amount_total / 100,
    soldAt: new Date(event.created * 1000).toISOString(),
    email: s.customer_details?.email,
    name: ship?.name || s.customer_details?.name,
    address: ship?.address,
    tracking: {
      ref: m.ref,
      code: m.code,
      utm_source: m.utm_source,
      utm_campaign: m.utm_campaign,
      utm_medium: m.utm_medium,
      utm_content: m.utm_content,
      discount: discount / 100,
    },
  };
}
async function recordPaid(order, owner, db, ads) {
  const { error } = await db.rpc("outpost_record_payment", { owner_id: owner, payment: order });
  if (error) throw error;
  // Replays retry attribution even if the first attempt stopped after the order commit.
  if (order.tracking.ref) {
    const ok = await ads.ingest({
      type: "sale",
      orderId: order.id,
      ref: order.tracking.ref,
      units: order.units,
      value: order.subtotal,
      soldAt: order.soldAt,
    });
    if (!ok) throw Error("Could not attribute paid order");
  }
}
module.exports = { sessionParams, paidOrder, recordPaid };
