"use strict";
// lib/demandFactory/moneyPage.js
// One-screen Money page aggregator: ideas waiting for Approve, products
// live per channel, pins posted, clicks, sales, money in, and what to
// make next. Big plain buttons live in the page; this module only counts.

const store = require("./store");
const { summarizeSales } = require("./learn");
const { seasonalQueue } = require("./bundles");
const { buildProductStats } = require("./productStats");
const shelfline = require("../shelflineClient");

// Real per-post stats from Shelfline, joined to factory products by tracked
// link in buildProductStats. Not connected or empty -> honest "no stats yet".
async function readShelflineStatsSafe() {
  try {
    await shelfline.loadStoredSettingsIntoEnv();
    if (!shelfline.isConfigured()) {
      return { stats: [], note: "No stats yet — Shelfline is not connected. Connect it in Video Drafts to bring in views, likes and comments." };
    }
    const result = await shelfline.getStats();
    if (!result.ok) return { stats: [], note: result.reason || "No stats yet — Shelfline did not return any per-post numbers." };
    if (!result.stats.length) return { stats: [], note: "No stats yet — Shelfline has not counted any posts." };
    return { stats: result.stats, note: null };
  } catch (err) {
    console.error("[demand-factory] shelfline stats error:", err.message);
    return { stats: [], note: "No stats yet — could not reach Shelfline right now." };
  }
}

async function moneySummary({ tenantId } = {}) {
  const [ideas, products, listings, pins, promos, sales, shelf] = await Promise.all([
    store.list("ideas", { tenantId }),
    store.list("products", { tenantId }),
    store.list("listings", { tenantId }),
    store.list("pins", { tenantId }),
    store.list("promos", { tenantId }),
    store.list("sales", { tenantId }),
    readShelflineStatsSafe(),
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
    productStats: buildProductStats({ products, pins, promos, sales, stats: shelf.stats }),
    statsNote: shelf.note,
    updatedAt: new Date().toISOString(),
  };
}

module.exports = { moneySummary };
