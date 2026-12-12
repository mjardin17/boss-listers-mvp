"use strict";

const { titleKey, safeUrl } = require("./sourcingFinder");

function makeBuyListEntry(item, now = () => new Date()) {
  const title = String(item?.title || item?.query || "").trim().replace(/\s+/g, " ").slice(0, 160);
  if (title.length < 2) return { error: "Include an item name." };
  const sourceUrl = item.sourceUrl ? safeUrl(item.sourceUrl) : null;
  if (item.sourceUrl && !sourceUrl) return { error: "The source link must be a secure HTTPS URL." };
  const amount = (value, allowZero = false) => value != null && Number.isFinite(Number(value)) && (allowZero ? Number(value) >= 0 : Number(value) > 0) ? Math.round(Number(value) * 100) / 100 : null;
  const estimatedProfit = item.estimatedProfit != null && Number.isFinite(Number(item.estimatedProfit)) ? Math.round(Number(item.estimatedProfit) * 100) / 100 : null;
  return { item: {
    id: require("node:crypto").randomUUID(),
    title,
    source: String(item.source || "Trend candidate").slice(0, 80),
    sourceUrl,
    price: amount(item.price),
    shippingCost: amount(item.shippingCost, true),
    soldMedian: amount(item.soldMedian),
    estimatedProfit,
    addedAt: now().toISOString(),
    purchased: false,
  } };
}

function mergeBuyListEntry(list = [], candidate) {
  const rows = Array.isArray(list) ? list : [];
  const duplicate = rows.find((entry) => titleKey(entry.title) === titleKey(candidate.title) && (entry.sourceUrl || "") === (candidate.sourceUrl || ""));
  if (duplicate) return { item: duplicate, duplicate: true, items: rows };
  return { item: candidate, duplicate: false, items: [candidate, ...rows].slice(0, 250) };
}

module.exports = { makeBuyListEntry, mergeBuyListEntry };
