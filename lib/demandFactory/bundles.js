"use strict";
// lib/demandFactory/bundles.js
// Bundles and seasonal calendar: auto-group related products into bundles
// at a discount, and queue seasonal ideas 6 to 8 weeks ahead (holidays,
// back to school, tax season, New Year). Everything stays a draft.

const clip = (v, n) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, n);

// Group products by niche into bundles (2+ products per bundle).
function buildBundles(products = [], { discountPercent = 20 } = {}) {
  const byNiche = new Map();
  for (const p of products) {
    const key = p.nicheId || p.nicheLabel || "general";
    if (!byNiche.has(key)) byNiche.set(key, []);
    byNiche.get(key).push(p);
  }
  const bundles = [];
  for (const [niche, items] of byNiche) {
    if (items.length < 2) continue;
    const sum = items.reduce((a, p) => a + (Number(p.price) || 0), 0);
    const bundlePrice = sum > 0 ? Math.round(sum * (1 - discountPercent / 100) * 100) / 100 : null;
    bundles.push({
      title: clip(`${items[0].nicheLabel || "Collector"} Bundle — ${items.length} printables`, 100),
      nicheId: items[0].nicheId || null,
      nicheLabel: items[0].nicheLabel || "General",
      productIds: items.map((p) => p.id).filter(Boolean),
      productTitles: items.map((p) => p.title),
      sumPrice: sum > 0 ? Math.round(sum * 100) / 100 : null,
      bundlePrice,
      discountPercent,
      status: "draft",
      lists: false,
    });
  }
  return bundles;
}

// Seasonal calendar: queue ideas 6-8 weeks ahead of each season.
const SEASONS = [
  { id: "new-year", label: "New Year", month: 0, day: 1, leadWeeks: 7, nicheId: "home", idea: "New Year planner and budget tracker" },
  { id: "tax-season", label: "Tax season", month: 3, day: 15, leadWeeks: 7, nicheId: "trades", idea: "Invoice and expense tracker for tax season" },
  { id: "back-to-school", label: "Back to school", month: 7, day: 15, leadWeeks: 7, nicheId: "teachers", idea: "Teacher planner and classroom organizer" },
  { id: "holidays", label: "Holidays", month: 11, day: 25, leadWeeks: 8, nicheId: "holidays", idea: "Holiday gift planner and shopping list" },
];

function seasonalQueue(now = new Date()) {
  return SEASONS.map((s) => {
    const event = new Date(now.getFullYear(), s.month, s.day);
    if (event < now) event.setFullYear(event.getFullYear() + 1);
    const daysUntil = Math.round((event - now) / 86400000);
    const weeksUntil = Math.round(daysUntil / 7);
    const due = weeksUntil <= s.leadWeeks + 1;
    return {
      ...s,
      eventDate: event.toISOString().slice(0, 10),
      daysUntil,
      weeksUntil,
      due,
      status: due ? "queue_now" : "waiting",
      note: due ? `Queue now: ${weeksUntil} weeks until ${s.label}.` : `${s.label} is ${weeksUntil} weeks away. Queue in ${weeksUntil - s.leadWeeks} weeks.`,
    };
  }).sort((a, b) => a.daysUntil - b.daysUntil);
}

module.exports = { buildBundles, seasonalQueue, SEASONS };
