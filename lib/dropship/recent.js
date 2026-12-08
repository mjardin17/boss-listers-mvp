// lib/dropship/recent.js
// Remembers products this server just parsed, so a blocked item page can
// still become a draft from those fields. The browser cannot fill this.

const TTL_MS = 30 * 60 * 1000;
const hits = new Map();

function offerFromFind(row) {
  if (!row || !row.title) return null;
  return {
    supplier: row.supplier || null,
    id: row.id || null,
    title: row.title,
    url: row.url || null,
    price: row.buyPrice != null ? row.buyPrice : null,
    currency: row.currency || null,
    images: row.image ? [row.image] : [],
    image: row.image || null,
    variants: [],
    stockState: null,
    singleUnit: row.singleUnit === true || row.singleUnit === false ? row.singleUnit : null,
    freeShipping: row.freeShipping === true || row.freeShipping === false ? row.freeShipping : null,
    shippingCost: row.shippingCost != null ? row.shippingCost : null,
  };
}

function rememberFinds(results, now = Date.now()) {
  for (const row of results || []) {
    const offer = offerFromFind(row);
    if (!offer) continue;
    const entry = { at: now, offer };
    if (offer.url) hits.set(offer.url.split("?")[0], entry);
    if (offer.supplier && offer.id) hits.set(`${offer.supplier}:${offer.id}`, entry);
  }
}

function recallFind(ref, now = Date.now()) {
  const keys = [];
  if (ref && ref.url) keys.push(String(ref.url).split("?")[0]);
  if (ref && ref.supplier && ref.id) keys.push(`${ref.supplier}:${ref.id}`);
  for (const key of keys) {
    const entry = hits.get(key);
    if (entry && now - entry.at < TTL_MS) return entry.offer;
  }
  return null;
}

module.exports = { rememberFinds, recallFind, offerFromFind };
