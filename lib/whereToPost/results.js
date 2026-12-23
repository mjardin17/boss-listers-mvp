// lib/whereToPost/results.js
// Learn from results — real data only. After Joshua taps "I posted it" he
// enters what happened (views, saves, messages, sale). Badges appear only
// when a real result exists; a destination with no data shows no badge.
// Nothing is estimated, averaged or invented.

// A single view is not success. "worked well" needs a real signal.
const WORKED_VIEWS_THRESHOLD = 100; // editable: views at or above this count as a signal

/**
 * Badge for one destination (optionally filtered to a product type).
 * @returns {{badge: "worked_well"|"did_nothing"|null, count: number, evidence: string}}
 */
function badgeFor(results = [], { productType = "" } = {}) {
  const rows = (Array.isArray(results) ? results : []).filter(
    (r) => !productType || !r.product_type || r.product_type === productType
  );
  if (rows.length === 0) return { badge: null, count: 0, evidence: "" };

  let worked = 0;
  let nothing = 0;
  for (const r of rows) {
    const views = Number(r.views) || 0;
    const saves = Number(r.saves) || 0;
    const messages = Number(r.messages) || 0;
    const sale = r.sale === true || Number(r.sale) > 0;
    const anyData =
      r.views !== null && r.views !== undefined ||
      r.saves !== null && r.saves !== undefined ||
      r.messages !== null && r.messages !== undefined;
    if (sale || messages > 0 || saves > 0 || views >= WORKED_VIEWS_THRESHOLD) worked += 1;
    else if (anyData && views === 0 && saves === 0 && messages === 0 && !sale) nothing += 1;
    else if (views > 0 || saves > 0 || messages > 0) nothing += 1; // weak signal: below threshold
  }

  if (worked > 0) {
    return {
      badge: "worked_well",
      count: rows.length,
      evidence: `${worked} of ${rows.length} recorded post${rows.length === 1 ? "" : "s"} with a real signal (sale, message, save or 100+ views).`,
    };
  }
  if (nothing > 0 && worked === 0) {
    return {
      badge: "did_nothing",
      count: rows.length,
      evidence: `${nothing} recorded post${nothing === 1 ? "" : "s"} with no response (0 views / saves / messages, no sale).`,
    };
  }
  return { badge: null, count: rows.length, evidence: "Recorded, but not enough data for a badge yet." };
}

/**
 * Rank destinations for a product type by what actually worked for that
 * type. Destinations with real results come first (worked first, then
 * nothing, then untried) — only real data changes the order.
 */
function rankByResults(destinations = [], { productType = "" } = {}) {
  const scored = destinations.map((d) => {
    const b = badgeFor(d.results || [], { productType });
    const rank = b.badge === "worked_well" ? 0 : b.badge === "did_nothing" ? 2 : 1;
    return { destination: d, badge: b, rank };
  });
  scored.sort((a, b) => a.rank - b.rank);
  return scored;
}

module.exports = { badgeFor, rankByResults, WORKED_VIEWS_THRESHOLD };
