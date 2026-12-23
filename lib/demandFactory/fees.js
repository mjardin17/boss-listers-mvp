"use strict";
// lib/demandFactory/fees.js
// Channel fees as stated on each channel's own pricing page. Numbers are
// NEVER written from memory: every entry starts as "needs verification"
// with the pricing-page URL, and only gets a number when Joshua (or a
// builder with web access) opens that page and records it with the date.
// Until then, listing drafts show "fee not yet recorded".

const FEES = [
  { channel: "jardins-outpost", label: "Jardins Outpost storefront", pricingUrl: "https://jardinsoutpost.pages.dev", fee: null, feeNote: null, recordedAt: null, status: "needs_verification" },
  { channel: "payhip", label: "Payhip (free plan)", pricingUrl: "https://payhip.com/pricing", fee: null, feeNote: null, recordedAt: null, status: "needs_verification" },
  { channel: "printful", label: "Printful store link", pricingUrl: "https://www.printful.com/pricing", fee: null, feeNote: null, recordedAt: null, status: "needs_verification" },
  { channel: "etsy", label: "Etsy (optional — costs money to open)", pricingUrl: "https://www.etsy.com/sell", fee: null, feeNote: null, recordedAt: null, status: "needs_verification" },
];

function feeFor(channel) {
  return FEES.find((f) => f.channel === channel) || null;
}

function feeLine(channel) {
  const f = feeFor(channel);
  if (!f) return "Fee not recorded.";
  if (f.fee == null) return `Fee not yet recorded — open ${f.pricingUrl} and record it with the date.`;
  return `${f.label}: ${f.feeNote || f.fee} (source: ${f.pricingUrl}, recorded ${f.recordedAt})`;
}

module.exports = { FEES, feeFor, feeLine };
