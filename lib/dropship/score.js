// lib/dropship/score.js
// 100-point dropship score. Every point comes from a number the caller
// already observed. A missing input scores 0 for that part and says why.
// Nothing here fetches, estimates a price, or fills a blank with a sample.

const WEIGHTS = { priceSpread: 40, soldComps: 20, singleUnit: 15, multiSource: 15, shipping: 10 };

const money = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

function positive(n) {
  const v = Number(n);
  return Number.isFinite(v) && v > 0 ? v : null;
}

function median(values) {
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function priceSpread(input) {
  const buy = positive(input.buyPrice);
  const sells = (Array.isArray(input.sellPrices) ? input.sellPrices : []).map(positive).filter(Boolean);
  if (!buy || !sells.length) {
    return { points: 0, note: "no buy price and sell price to compare" };
  }
  const sell = median(sells);
  const ratio = (sell - buy) / sell;
  if (ratio <= 0) return { points: 0, note: `buy ${money(buy)} is not below the sell median ${money(sell)}` };
  const points = Math.round(Math.min(1, ratio / 0.5) * WEIGHTS.priceSpread);
  return { points, note: `spread ${Math.round(ratio * 100)}% (buy ${money(buy)}, sell median ${money(sell)})` };
}

function soldComps(input) {
  const comps = Number(input.soldCompCount);
  const sold = Number(input.soldCount);
  if (Number.isFinite(comps) && comps > 0) {
    return { points: Math.min(WEIGHTS.soldComps, Math.round(comps * 4)), note: `${comps} sold comparable listing(s)` };
  }
  if (Number.isFinite(sold) && sold > 0) {
    const points = Math.min(WEIGHTS.soldComps, Math.round(WEIGHTS.soldComps * Math.log10(1 + sold) / Math.log10(501)));
    return { points, note: `${sold} units sold on the source` };
  }
  if (comps === 0 || sold === 0) return { points: 0, note: "source showed zero sold" };
  return { points: 0, note: "no sold comps found" };
}

function singleUnit(input) {
  if (input.singleUnit === true) return { points: WEIGHTS.singleUnit, note: "sold as a single unit" };
  if (input.singleUnit === false) return { points: 0, note: "not available as a single unit" };
  return { points: 0, note: "single-unit availability not shown" };
}

function multiSource(input) {
  const n = Number.isFinite(Number(input.sourceCount)) ? Math.max(0, Math.floor(Number(input.sourceCount))) : 0;
  return { points: n >= 3 ? WEIGHTS.multiSource : 0, note: `found on ${n} source(s)` };
}

function shipping(input) {
  const buy = positive(input.buyPrice);
  if (input.freeShipping === true) return { points: WEIGHTS.shipping, note: "free shipping shown" };
  const cost = Number(input.shippingCost);
  if (Number.isFinite(cost) && cost >= 0) {
    if (cost === 0) return { points: WEIGHTS.shipping, note: "shipping cost 0" };
    if (buy && cost / buy <= 0.2) return { points: 6, note: `shipping cost ${money(cost)}` };
    return { points: 3, note: `shipping cost ${money(cost)}` };
  }
  if (input.freeShipping === false) return { points: 0, note: "shipping is charged; cost not shown" };
  return { points: 0, note: "shipping not shown" };
}

function scoreFind(input = {}) {
  const parts = [
    ["priceSpread", "Price spread", priceSpread(input)],
    ["soldComps", "Sold comps", soldComps(input)],
    ["singleUnit", "Single-unit availability", singleUnit(input)],
    ["multiSource", "Found on 3+ sources", multiSource(input)],
    ["shipping", "Shipping", shipping(input)],
  ].map(([key, label, part]) => ({ key, label, points: part.points, max: WEIGHTS[key], note: part.note }));
  const total = parts.reduce((sum, part) => sum + part.points, 0);
  return { total, breakdown: parts, suggested: total >= 70 };
}

module.exports = { scoreFind, WEIGHTS, money, median };
