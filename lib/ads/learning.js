"use strict";
// Flights and reservations are UTC-day scoped. Recompute the correction from
// persisted outcomes so repeated runs can't apply a lesson twice, and late
// conversions feed the next ranking rather than permanently biasing it.
const DAY = 86400000;
const clip = (x) => Math.max(-1, Math.min(1, x));
const eligible = (c) =>
  ["active", "paused", "needs_review"].includes(c.status) &&
  c.plan.budget > 0 &&
  Number.isFinite(c.plan.expectedReturn);
const measured = (c) => c.spend > 0 || c.sales > 0;
const dollars = (n) => `${n < 0 ? "-" : ""}$${Math.abs(n).toFixed(2)}`;

function feedback(campaigns, now = new Date()) {
  const today = Date.parse(now.toISOString().slice(0, 10));
  const byPlatform = new Map(),
    bySku = new Map(),
    lessons = [];
  function observe(map, key, signal, recency) {
    const bucket = map.get(key) || { sum: 0, count: 0 };
    bucket.sum += signal * recency;
    bucket.count += recency;
    map.set(key, bucket);
  }
  for (const c of campaigns) {
    const age = (today - Date.parse(c.day)) / DAY;
    if (!eligible(c) || !(age >= 1 && age <= 30)) continue;
    const { platform, item, budget, expectedReturn } = c.plan;
    const difference = Math.round((c.profit - expectedReturn) * 100) / 100;
    if (measured(c)) {
      // One neutral prior observation, a 7-day half-life and clipped errors
      // keep a single lucky sale from dominating future exploration.
      const signal = clip(difference / budget),
        recency = 2 ** (-(age - 1) / 7);
      observe(byPlatform, platform, signal, recency);
      observe(bySku, item.sku, signal, recency);
    }
    if (age !== 1 || c.lesson) continue;
    const prefix = `${c.day} ${platform} ${item.sku} (${c.plan.ref}): I predicted ${dollars(expectedReturn)} profit.`;
    const outcome = measured(c)
      ? `Reported profit was ${dollars(c.profit)} after ${dollars(c.spend)} spent and ${c.sales} sales. ${difference === 0 ? "On target; no change." : `${dollars(Math.abs(difference))} ${difference > 0 ? "above" : "below"} target. Give this item and channel ${difference > 0 ? "more" : "less"} weight.`}`
      : "No spend or sales reported. I cannot judge profit yet, so I left the weights alone.";
    lessons.push({ id: c.id, text: `${prefix} ${outcome}` });
  }
  function weight(row) {
    return row ? 1 + (0.25 * row.sum) / (1 + row.count) : 1;
  }
  return {
    lessons,
    weights: (platform, sku) => ({ channel: weight(byPlatform.get(platform)), item: weight(bySku.get(sku)) }),
  };
}
module.exports = { feedback };
