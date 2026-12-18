function cameBackRates(rows) {
  const sources = new Map(); const store = new Map();
  for (const row of rows || []) {
    if (row.status !== "paid") continue;
    const date = Date.parse(row.paid_at);
    if (!Number.isFinite(date)) continue;
    if (row.source_site === "jardins-outpost") store.set(row.buyer_hash, Math.min(store.get(row.buyer_hash) ?? Infinity, date));
    else {
      const buyers = sources.get(row.source_site) || new Map();
      buyers.set(row.buyer_hash, Math.min(buyers.get(row.buyer_hash) ?? Infinity, date));
      sources.set(row.source_site, buyers);
    }
  }
  return Object.fromEntries([...sources].map(([site, buyers]) => {
    const returned = [...buyers].filter(([buyer, boughtAt]) => store.has(buyer) && store.get(buyer) > boughtAt).length;
    return [site, { buyers: buyers.size, returned, rate: buyers.size ? Number((returned / buyers.size * 100).toFixed(1)) : 0 }];
  }));
}
function signupAttribution(source = {}) {
  return {
    site: String(source.site || "").trim().slice(0, 80),
    card: String(source.card || "").trim().slice(0, 120),
    code: String(source.code || "").trim().toUpperCase().slice(0, 40),
    social: String(source.social || "").trim().slice(0, 120),
  };
}
module.exports = { cameBackRates, signupAttribution };
