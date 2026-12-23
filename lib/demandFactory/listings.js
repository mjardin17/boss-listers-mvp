"use strict";
// lib/demandFactory/listings.js
// Listing drafts with title, description, tags and a price from evidence.
// Default channels are free to open: Jardins Outpost storefront (existing),
// Payhip (digital, free plan) and Printful's own store link. Etsy format
// stays available but is marked "costs money to open, optional".
// If a channel is not connected, the draft shows "not connected" with a
// link to the sign-in hub. Nothing lists without Joshua's Approve.

const { STORE_URL } = require("../myStore");
const { feeFor } = require("./fees");
const { isBlocked } = require("./niches");

const clip = (v, n) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, n);

const CHANNELS = [
  { id: "jardins-outpost", label: "Jardins Outpost storefront", free: true, default: true },
  { id: "payhip", label: "Payhip (digital, free plan)", free: true, default: true },
  { id: "printful", label: "Printful store link", free: true, default: true },
  { id: "etsy", label: "Etsy (costs money to open, optional)", free: false, default: false },
];

function channelStatus(channelId, env = process.env) {
  if (channelId === "jardins-outpost") {
    return { channel: channelId, connected: true, status: "connected", detail: `Existing storefront at ${STORE_URL}.`, signinHubUrl: "/signin" };
  }
  if (channelId === "payhip") {
    const hasKey = Boolean(String(env.PAYHIP_API_KEY || "").trim());
    return {
      channel: channelId, connected: hasKey, status: hasKey ? "configured" : "not_connected",
      detail: hasKey ? "PAYHIP_API_KEY is set. Payhip has no product-listing API, so products are created in the Payhip dashboard from this draft." : "Not connected. Add PAYHIP_API_KEY in the server's secret settings.",
      signinHubUrl: "/signin",
    };
  }
  if (channelId === "printful") {
    const hasKey = Boolean(String(env.PRINTFUL_API_KEY || "").trim());
    return {
      channel: channelId, connected: hasKey, status: hasKey ? "configured" : "not_connected",
      detail: hasKey ? "PRINTFUL_API_KEY is set. Drafts go to Printful as drafts only." : "Not connected. Add PRINTFUL_API_KEY in the server's secret settings.",
      signinHubUrl: "/signin",
    };
  }
  if (channelId === "etsy") {
    const hasKey = Boolean(String(env.ETSY_KEYSTRING || "").trim());
    return {
      channel: channelId, connected: hasKey, status: hasKey ? "configured" : "not_connected",
      detail: "Costs money to open — optional. Etsy format is available but never the default.",
      signinHubUrl: "/signin",
    };
  }
  return { channel: channelId, connected: false, status: "not_connected", detail: "Unknown channel.", signinHubUrl: "/signin" };
}

// Price from evidence: median of observed prices, rounded to a clean .99.
// Returns null when there is no price evidence (never invented).
function priceFromEvidence(idea) {
  const pe = idea && idea.priceEvidence;
  if (!pe || !Number.isFinite(pe.median) || pe.median <= 0) return null;
  const clean = Math.max(1, Math.floor(pe.median) + 0.99);
  return { price: clean, basis: `Median of ${pe.count} observed price(s) at $${pe.median.toFixed(2)}`, median: pe.median };
}

function buildListingDraft({ product, channelId = "jardins-outpost", env = process.env } = {}) {
  const ch = CHANNELS.find((c) => c.id === channelId);
  if (!ch) throw new Error(`Unknown channel: ${channelId}`);
  const title = clip(product && product.title, 140);
  if (!title) throw new Error("Product needs a title");
  if (isBlocked(title)) throw new Error("Blocked term in listing title");
  const priced = product && product.priceEvidence ? priceFromEvidence({ priceEvidence: product.priceEvidence }) : (product && product.price != null ? { price: Number(product.price), basis: product.priceBasis || "set by seller" } : null);
  const status = channelStatus(channelId, env);
  const fee = feeFor(channelId);
  const description = clip(product && product.description, 2000) || `${title}. Digital download, instant delivery. Generic utility, no brand names or art.`;
  const tags = Array.isArray(product && product.tags) ? product.tags.slice(0, 13).map((t) => clip(t, 30)).filter(Boolean) : [];
  return {
    title,
    description,
    tags,
    price: priced ? priced.price : null,
    priceBasis: priced ? priced.basis : "No price evidence yet — set a price before listing.",
    channel: channelId,
    channelLabel: ch.label,
    channelFree: ch.free,
    channelDefault: ch.default,
    channelStatus: status,
    fee: fee ? { fee: fee.fee, feeNote: fee.feeNote, pricingUrl: fee.pricingUrl, recordedAt: fee.recordedAt, status: fee.status } : null,
    productId: product && product.id ? product.id : null,
    productTitle: product && product.title ? product.title : null,
    status: "draft",
    lists: false,
  };
}

function buildAllChannelDrafts({ product, env = process.env } = {}) {
  return CHANNELS.map((c) => buildListingDraft({ product, channelId: c.id, env }));
}

module.exports = { CHANNELS, channelStatus, priceFromEvidence, buildListingDraft, buildAllChannelDrafts };
