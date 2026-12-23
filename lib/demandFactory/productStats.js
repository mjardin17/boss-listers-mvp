"use strict";
// lib/demandFactory/productStats.js
// Pin and video stats joined to demand factory products BY TRACKED LINK.
// Every demand factory pin and promo carries a tracked UTM link with
// utm_campaign=demand-factory-<productRef>, so real per-post numbers from
// Shelfline (joined by that link, or by a recorded Shelfline/video draft id)
// can be shown next to each product. Real numbers only: when nothing has
// been counted, stats stay null and the UI says "no stats yet".

// The utm_campaign marker used by every factory pin/promo for a product.
function campaignFor(productId) {
  return `demand-factory-${String(productId || "").slice(0, 20)}`.toLowerCase();
}

// True when a Shelfline stat row belongs to a product: its public link
// carries the product's tracked UTM campaign, or it was posted from a draft
// whose id the promo recorded (shelflineDraftId / videoDraftId).
function statMatchesProduct(stat, productId, promoDraftIds) {
  const link = String((stat && stat.link) || "").toLowerCase();
  const campaign = campaignFor(productId);
  if (link && campaign && link.includes(campaign)) return true;
  const draftId = String((stat && stat.draftId) || "");
  if (draftId && promoDraftIds.has(draftId)) return true;
  return false;
}

function sumOrNullOrZero(rows, field) {
  const withValues = rows.filter((r) => r[field] !== null && r[field] !== undefined && Number.isFinite(Number(r[field])));
  if (!withValues.length) return null;
  return withValues.reduce((acc, r) => acc + Number(r[field]), 0);
}

/**
 * Per-product stats row for the Money page.
 * products/pins/promos/sales come from the demand factory store; stats are
 * real per-post rows from Shelfline (already normalized by getStats).
 */
function buildProductStats({ products = [], pins = [], promos = [], sales = [], stats = [] } = {}) {
  const statRows = Array.isArray(stats) ? stats : [];
  return (Array.isArray(products) ? products : []).map((p) => {
    const id = String(p.id || "");
    const productPins = (Array.isArray(pins) ? pins : []).filter((pin) => String(pin.productId) === id);
    const productPromos = (Array.isArray(promos) ? promos : []).filter((pr) => String(pr.productId) === id);
    const promoDraftIds = new Set(
      productPromos
        .flatMap((pr) => [pr.shelflineDraftId, pr.videoDraftId])
        .filter(Boolean)
        .map(String)
    );
    const matched = statRows.filter((s) => statMatchesProduct(s, id, promoDraftIds));

    const productSales = (Array.isArray(sales) ? sales : []).filter((s) => String(s.productId) === id);
    const salesCount = productSales.length;
    const moneyIn = Math.round(productSales.reduce((a, s) => a + (Number(s.amount) || 0), 0) * 100) / 100;

    const views = sumOrNullOrZero(matched, "views");
    const pinClicks = productPins.reduce((a, pin) => a + (Number(pin.clicks) || 0), 0);
    const clickToSaleRate =
      views !== null && views > 0 ? Math.round((salesCount / views) * 10000) / 10000 : null;

    return {
      productId: p.id,
      title: p.title || "Untitled product",
      status: p.status || "draft",
      pins: {
        total: productPins.length,
        posted: productPins.filter((pin) => pin.status === "posted").length,
        clicks: pinClicks,
      },
      videos: {
        total: productPromos.length,
        posted: productPromos.filter((pr) => pr.status === "posted" || pr.status === "published").length,
        statsCount: matched.length,
        views,
        likes: sumOrNullOrZero(matched, "likes"),
        comments: sumOrNullOrZero(matched, "comments"),
        watchTimeSeconds: sumOrNullOrZero(matched, "watchTimeSeconds"),
      },
      sales: salesCount,
      moneyIn,
      clickToSaleRate,
    };
  });
}

module.exports = { campaignFor, statMatchesProduct, buildProductStats };
