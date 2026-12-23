"use strict";
// lib/demandFactory/moneyPage.js
// One-screen Money page aggregator: ideas waiting for Approve, products
// live per channel, pins posted, clicks, sales, money in, and what to
// make next. Big plain buttons live in the page; this module only counts.

const store = require("./store");
const { summarizeSales } = require("./learn");
const { seasonalQueue } = require("./bundles");

async function moneySummary({ tenantId } = {}) {
  const [ideas, products, listings, pins, promos, sales] = await Promise.all([
    store.list("ideas", { tenantId }),
    store.list("products", { tenantId }),
    store.list("listings", { tenantId }),
    store.list("pins", { tenantId }),
    store.list("promos", { tenantId }),
    store.list("sales", { tenantId }),
  ]);
  const liveByChannel = {};
  for (const l of listings) {
    if (l.status !== "live") continue;
    liveByChannel[l.channel] = (liveByChannel[l.channel] || 0) + 1;
  }
  const learn = summarizeSales(sales);
  const moneyIn = sales.reduce((a, s) => a + (Number(s.amount) || 0), 0);
  const next = seasonalQueue().find((s) => s.due) || null;
  return {
    ideasWaitingApprove: ideas.filter((i) => i.status === "draft" || i.status === "waiting_approve").length,
    productsDraft: products.filter((p) => p.status === "draft").length,
    productsApproved: products.filter((p) => p.status === "approved").length,
    productsLive: products.filter((p) => p.status === "live").length,
    liveByChannel,
    pinsDraft: pins.filter((p) => p.status === "draft").length,
    pinsPosted: pins.filter((p) => p.status === "posted").length,
    promosDraft: promos.filter((p) => p.status === "draft").length,
    clicks: pins.reduce((a, p) => a + (Number(p.clicks) || 0), 0) + promos.reduce((a, p) => a + (Number(p.clicks) || 0), 0),
    sales: sales.length,
    moneyIn: Math.round(moneyIn * 100) / 100,
    learn,
    nextSeasonal: next,
    updatedAt: new Date().toISOString(),
  };
}

module.exports = { moneySummary };
