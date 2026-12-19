// Read/modify the seller-owned listing through the existing channel
// connectors. This module never creates a listing, buys a shipping label, or
// changes inventory. Callers must additionally pass the EMPIRE_LIVE gate.
const { EbayConnector, EtsyConnector, ShopifyConnector } = require("./apiConnectors");
const { WhatnotConnector } = require("./WhatnotConnector");

const SITE_ACTION_TIMEOUT_MS = 1300;

function text(value) { return typeof value === "string" || typeof value === "number" ? String(value) : ""; }
function positivePrice(value) {
  const price = Number(value);
  return Number.isFinite(price) && price > 0 ? Number(price.toFixed(2)) : null;
}
function listingId(proposal) { return text(proposal.listing_id || proposal.listingId || proposal.external_listing_id); }
function offerId(proposal) { return text(proposal.offer_id || proposal.offerId); }
function variantId(proposal) { return text(proposal.variant_id || proposal.variantId); }
function productId(proposal) { return text(proposal.product_id || proposal.productId); }
function siteOf(proposal) { return text(proposal.site || proposal.marketplace || proposal.platform).toLowerCase(); }
function priceOf(proposal) { return positivePrice(proposal.new_price ?? proposal.newPrice ?? proposal.target_price ?? proposal.price); }
function safeResult(site, extra = {}) { return { site, ...extra }; }

async function fetchJson(url, options, genericError) {
  const response = await fetch(url, { ...options, signal: options?.signal || AbortSignal.timeout(SITE_ACTION_TIMEOUT_MS) });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(genericError);
  return body || {};
}

async function ebayPrice(proposal, tenantId, price) {
  const id = offerId(proposal);
  if (!id) return safeResult("ebay", { applied: false, reason: "This eBay proposal has no offer ID." });
  const connector = new EbayConnector();
  const token = await connector._getAccessToken(tenantId);
  const base = EbayConnector.apiBase();
  const url = `${base}/sell/inventory/v1/offer/${encodeURIComponent(id)}`;
  const headers = { Authorization: `Bearer ${token}`, Accept: "application/json", "Content-Type": "application/json" };
  const current = await fetchJson(url, { headers }, "eBay offer could not be read.");
  const currentPrice = positivePrice(current.pricingSummary?.price?.value);
  if (currentPrice == null) return safeResult("ebay", { applied: false, reason: "The current eBay offer price is unavailable; no update was sent." });
  const currentCurrency = current.pricingSummary?.price?.currency || "USD";
  const body = { ...current, pricingSummary: { ...current.pricingSummary, price: { ...current.pricingSummary?.price, value: price.toFixed(2), currency: currentCurrency } } };
  const response = await fetch(url, { method: "PUT", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(SITE_ACTION_TIMEOUT_MS) });
  if (!response.ok) return safeResult("ebay", { applied: false, reason: "eBay did not accept the offer price update." });
  return safeResult("ebay", { applied: true, old_price: currentPrice, new_price: price, undo: { site: "ebay", offer_id: id, old_price: currentPrice }, listing_id: listingId(proposal), sku: text(proposal.sku) || null });
}

async function etsyPrice(proposal, tenantId, price) {
  const id = listingId(proposal);
  if (!id) return safeResult("etsy", { applied: false, reason: "This Etsy proposal has no listing ID." });
  const connector = new EtsyConnector();
  const cached = await connector._getAccessToken(tenantId);
  const headers = { Authorization: `Bearer ${cached.token}`, "x-api-key": process.env.ETSY_KEYSTRING || "", Accept: "application/json", "Content-Type": "application/json" };
  const url = `${EtsyConnector.API_BASE}/shops/${encodeURIComponent(cached.shopId)}/listings/${encodeURIComponent(id)}`;
  const current = await fetchJson(url, { headers }, "Etsy listing could not be read.");
  const oldMoney = current.price;
  const oldPrice = positivePrice(oldMoney?.amount != null && oldMoney?.divisor ? Number(oldMoney.amount) / Number(oldMoney.divisor) : oldMoney);
  if (oldPrice == null) return safeResult("etsy", { applied: false, reason: "The current Etsy listing price is unavailable; no update was sent." });
  const response = await fetch(url, { method: "PUT", headers, body: JSON.stringify({ price }), signal: AbortSignal.timeout(SITE_ACTION_TIMEOUT_MS) });
  if (!response.ok) return safeResult("etsy", { applied: false, reason: "Etsy did not accept the listing price update." });
  return safeResult("etsy", { applied: true, old_price: oldPrice, new_price: price, undo: { site: "etsy", listing_id: id, old_price: oldPrice }, listing_id: id, sku: text(proposal.sku) || null });
}

async function shopifyPrice(proposal, tenantId, price) {
  const id = variantId(proposal);
  if (!id) return safeResult("shopify", { applied: false, reason: "This Shopify proposal has no variant ID." });
  const connector = new ShopifyConnector();
  const cached = await connector._getAccessToken(tenantId);
  let origin;
  try { origin = ShopifyConnector.normalizeStoreOrigin(cached.accountIdentifier || process.env.SHOPIFY_STORE_URL); }
  catch { return safeResult("shopify", { applied: false, reason: "The connected Shopify store address is unavailable." }); }
  const host = new URL(origin).hostname;
  if (!host.endsWith(".myshopify.com")) return safeResult("shopify", { applied: false, reason: "The connected Shopify store address is not a verified Shopify host." });
  const url = `${origin}/admin/api/2024-10/variants/${encodeURIComponent(id)}.json`;
  const headers = { "X-Shopify-Access-Token": cached.token, Accept: "application/json", "Content-Type": "application/json" };
  const current = await fetchJson(url, { headers }, "Shopify variant could not be read.");
  const oldPrice = positivePrice(current.variant?.price);
  if (oldPrice == null) return safeResult("shopify", { applied: false, reason: "The current Shopify variant price is unavailable; no update was sent." });
  const response = await fetch(url, { method: "PUT", headers, body: JSON.stringify({ variant: { id, price: price.toFixed(2) } }), signal: AbortSignal.timeout(SITE_ACTION_TIMEOUT_MS) });
  if (!response.ok) return safeResult("shopify", { applied: false, reason: "Shopify did not accept the variant price update." });
  return safeResult("shopify", { applied: true, old_price: oldPrice, new_price: price, undo: { site: "shopify", variant_id: id, old_price: oldPrice }, listing_id: text(proposal.product_id || "") || null, sku: text(proposal.sku) || null });
}

async function whatnotPrice(proposal, tenantId, price) {
  const pId = productId(proposal);
  const vId = variantId(proposal);
  if (!pId || !vId) return safeResult("whatnot", { applied: false, reason: "This Whatnot proposal needs both product and variant IDs." });
  const connector = new WhatnotConnector();
  const variants = await connector.listVariants(pId, { tenantId });
  const current = variants.find((entry) => String(entry.id) === vId);
  const oldPrice = positivePrice(current?.price?.amount ?? current?.price);
  if (oldPrice == null) return safeResult("whatnot", { applied: false, reason: "The current Whatnot variant price is unavailable; no update was sent." });
  const result = await connector._request("PATCH", `/products/${encodeURIComponent(pId)}/variants`, { tenantId, body: { allow_partial_updates: false, variants: [{ id: vId, price: { amount: price.toFixed(2), currency: String(current.price?.currency || "USD") } }] } });
  if (Array.isArray(result?.errors) && result.errors.length) return safeResult("whatnot", { applied: false, reason: "Whatnot did not accept the variant price update." });
  return safeResult("whatnot", { applied: true, old_price: oldPrice, new_price: price, undo: { site: "whatnot", product_id: pId, variant_id: vId, old_price: oldPrice }, listing_id: pId, sku: text(proposal.sku) || null });
}

async function updatePrice(proposal, tenantId, price) {
  const site = siteOf(proposal);
  if (site === "ebay") return ebayPrice(proposal, tenantId, price);
  if (site === "etsy") return etsyPrice(proposal, tenantId, price);
  if (site === "shopify") return shopifyPrice(proposal, tenantId, price);
  if (site === "whatnot") return whatnotPrice(proposal, tenantId, price);
  return safeResult(site || "unknown", { applied: false, reason: "Price updates are not available for this selling site." });
}

async function ebayShipping(proposal, tenantId) {
  const orderId = text(proposal.order_id || proposal.orderId);
  const trackingNumber = text(proposal.tracking_number || proposal.trackingNumber);
  const carrier = text(proposal.shipping_carrier_code || proposal.carrier_code || proposal.carrierCode);
  const lineItems = Array.isArray(proposal.line_items) ? proposal.line_items : Array.isArray(proposal.lineItems) ? proposal.lineItems : [];
  if (!orderId || !trackingNumber || !carrier || !lineItems.length) return safeResult("ebay", { applied: false, reason: "This shipping proposal needs an order ID, carrier, tracking number and line items." });
  const connector = new EbayConnector();
  const token = await connector._getAccessToken(tenantId);
  const response = await fetch(`${EbayConnector.apiBase()}/sell/fulfillment/v1/order/${encodeURIComponent(orderId)}/shipping_fulfillment`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ trackingNumber, shippingCarrierCode: carrier, shippedDate: new Date().toISOString(), lineItems: lineItems.map((item) => ({ lineItemId: text(item.line_item_id || item.lineItemId), quantity: Math.max(1, Math.floor(Number(item.quantity) || 1)) })) }),
    signal: AbortSignal.timeout(SITE_ACTION_TIMEOUT_MS),
  });
  if (!response.ok) return safeResult("ebay", { applied: false, reason: "eBay did not accept the shipping fulfillment update." });
  return safeResult("ebay", { applied: true });
}

async function ebayAds(proposal, tenantId) {
  const adId = text(proposal.ad_id || proposal.adId);
  const rate = Number(proposal.promoted_rate ?? proposal.bid_percentage ?? proposal.bidPercentage);
  if (!adId || !Number.isFinite(rate) || rate <= 0 || rate > 100) return safeResult("ebay", { applied: false, reason: "This promoted listing proposal needs an ad ID and a valid rate from 0 to 100." });
  const connector = new EbayConnector();
  const token = await connector._getAccessToken(tenantId);
  const base = EbayConnector.apiBase();
  const url = `${base}/sell/marketing/v1/ad/${encodeURIComponent(adId)}`;
  const headers = { Authorization: `Bearer ${token}`, Accept: "application/json", "Content-Type": "application/json" };
  const current = await fetchJson(url, { headers }, "The eBay promoted listing could not be read.");
  const body = { ...current, bidPercentage: String(rate) };
  const response = await fetch(url, { method: "PUT", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(SITE_ACTION_TIMEOUT_MS) });
  if (!response.ok) return safeResult("ebay", { applied: false, reason: "eBay did not accept the promoted listing rate update." });
  return safeResult("ebay", { applied: true });
}

async function applyDecision({ kind, proposal, tenantId, env = process.env }) {
  if (env.EMPIRE_LIVE !== "1") return { applied: false, results: [{ site: siteOf(proposal) || "unknown", applied: false, reason: "Live changes are disabled (EMPIRE_LIVE is not 1)." }] };
  if (!proposal || typeof proposal !== "object" || Array.isArray(proposal)) return { applied: false, results: [{ site: "unknown", applied: false, reason: "The proposal payload is missing or invalid." }] };
  try {
    if (kind === "repricing") {
      const price = priceOf(proposal);
      if (price == null) return { applied: false, results: [{ site: siteOf(proposal) || "unknown", applied: false, reason: "The approved proposal does not contain a valid positive price." }] };
      const result = await updatePrice(proposal, tenantId, price);
      return { applied: result.applied === true, results: [result] };
    }
    if (kind === "shipping") {
      if (siteOf(proposal) !== "ebay") return { applied: false, results: [safeResult(siteOf(proposal) || "unknown", { applied: false, reason: "Shipping updates are not supported for this selling site." })] };
      const result = await ebayShipping(proposal, tenantId);
      return { applied: result.applied === true, results: [result] };
    }
    if (kind === "ads") {
      if (siteOf(proposal) !== "ebay") return { applied: false, results: [safeResult(siteOf(proposal) || "unknown", { applied: false, reason: "Promoted listing rate updates are not supported for this selling site." })] };
      const result = await ebayAds(proposal, tenantId);
      return { applied: result.applied === true, results: [result] };
    }
    return { applied: false, results: [{ site: siteOf(proposal) || "unknown", applied: false, reason: "This decision type is not supported." }] };
  } catch {
    return { applied: false, results: [{ site: siteOf(proposal) || "unknown", applied: false, reason: "The selling site could not confirm the approved change." }] };
  }
}

async function undoPrice({ undo, tenantId, env = process.env }) {
  if (env.EMPIRE_LIVE !== "1") return { applied: false, reason: "Live changes are disabled (EMPIRE_LIVE is not 1)." };
  if (!undo || typeof undo !== "object") return { applied: false, reason: "No saved previous price is available." };
  try {
    const result = await updatePrice({ ...undo, price: undo.old_price, new_price: undo.old_price }, tenantId, positivePrice(undo.old_price));
    return result.applied ? { applied: true } : { applied: false, reason: result.reason || "The previous price could not be restored." };
  } catch {
    return { applied: false, reason: "The selling site could not confirm the price restore." };
  }
}

module.exports = { applyDecision, updatePrice, undoPrice, positivePrice };
