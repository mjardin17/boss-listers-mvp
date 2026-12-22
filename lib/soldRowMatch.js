"use strict";
// lib/soldRowMatch.js
// Matches sold inventory rows (a stock decrement that has no eBay order ID) to eBay orders.
// Pure: no network, no database. The caller reads the rows and writes the answers.
//
// CONFIDENT only when one order clearly fits: the same SKU, sold within 3 days, a price
// in line with the listed price (when known), enough units, and no other order close
// behind. Anything that fits more than one way, or fits on title alone, or disagrees on
// price, is UNSURE and waits for Josh. A row that fits no order is simply not matched.

const DAY = 86400000;
const CONFIDENT_DAYS = 3;
const MAX_DAYS = 14;
const PRICE_TOLERANCE = 0.15;
const RUNNER_UP_MARGIN = 15;

const words = (text) =>
  new Set(
    String(text || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .split(" ")
      .filter((w) => w.length > 1),
  );

/** Share of words two titles have in common (0 to 1), or null when either title is empty. */
function titleSimilarity(a, b) {
  const left = words(a);
  const right = words(b);
  if (!left.size || !right.size) return null;
  let shared = 0;
  for (const w of left) if (right.has(w)) shared += 1;
  return shared / (left.size + right.size - shared);
}

const money = (n) => `$${Number(n).toFixed(2)}`;

/** How one sold row fits one order: the best line of that order, or null when it does not fit at all. */
function candidateFor(row, order) {
  const skuKey = String(row.sku || "").toLowerCase();
  let best = null;
  for (const line of order.lines || []) {
    const skuMatch = Boolean(skuKey) && String(line.sku || "").toLowerCase() === skuKey;
    const titleSim = titleSimilarity(row.title, line.title);
    if (!skuMatch && !(titleSim != null && titleSim >= 0.6)) continue;
    const dayDiff =
      row.soldAt && order.soldAt && Number.isFinite(Date.parse(row.soldAt)) && Number.isFinite(Date.parse(order.soldAt))
        ? Math.abs(Date.parse(row.soldAt) - Date.parse(order.soldAt)) / DAY
        : null;
    if (dayDiff != null && dayDiff > MAX_DAYS) continue;
    const units = Math.max(1, Number(line.quantity) || 1);
    const qtyOk = units >= Math.max(1, Number(row.quantity) || 1);
    const unitPrice = line.total != null && Number.isFinite(Number(line.total)) ? Number(line.total) / units : null;
    const ask = Number(row.askPrice);
    const priceFit =
      unitPrice != null && ask > 0 ? Math.abs(unitPrice - ask) / ask <= PRICE_TOLERANCE : null;

    let score = skuMatch ? 40 : 0;
    if (dayDiff != null) score += dayDiff <= CONFIDENT_DAYS ? 25 : 10;
    if (priceFit === true) score += 15;
    if (priceFit === false) score -= 15;
    score += titleSim != null && titleSim >= 0.5 ? 20 : Math.round((titleSim || 0) * 10);
    score = Math.max(0, Math.min(100, Math.round(score)));

    const reasons = [skuMatch ? "same SKU" : "similar title, different SKU"];
    if (dayDiff != null) reasons.push(dayDiff <= 1 ? "sold within a day" : `sold ${Math.round(dayDiff)} days apart`);
    if (priceFit === false) reasons.push(`order price ${money(unitPrice)} vs listed ${money(ask)}`);
    if (titleSim != null && titleSim < 0.5) reasons.push("title looks different");
    if (!qtyOk) reasons.push("order has fewer units than this sale");

    const candidate = {
      orderId: String(order.orderId),
      skuMatch,
      titleSim,
      dayDiff,
      qtyOk,
      priceFit,
      score,
      reasons,
    };
    if (!best || candidate.score > best.score) best = candidate;
  }
  return best;
}

/**
 * @param {{ soldRows: Array<{id: string, sku: string, title?: string, soldAt?: string, quantity?: number, askPrice?: number}>,
 *           orders: Array<{orderId: string, soldAt?: string, lines: Array<{sku?: string, title?: string, quantity?: number, total?: number}>}> }} input
 * @returns {{ confident: object[], unsure: object[], none: string[] }}
 */
function matchSoldRows({ soldRows = [], orders = [] } = {}) {
  const confident = [];
  const unsure = [];
  const none = [];
  for (const row of soldRows) {
    const cands = orders
      .map((order) => ({ order, c: candidateFor(row, order) }))
      .filter((x) => x.c)
      .map((x) => x.c)
      .sort((a, b) => b.score - a.score || a.orderId.localeCompare(b.orderId));
    if (!cands.length) {
      none.push(String(row.id));
      continue;
    }
    const best = cands[0];
    const second = cands[1];
    const clear =
      best.skuMatch &&
      best.dayDiff != null &&
      best.dayDiff <= CONFIDENT_DAYS &&
      best.qtyOk &&
      best.priceFit !== false &&
      (best.titleSim == null || best.titleSim >= 0.5) &&
      (!second || best.score - second.score >= RUNNER_UP_MARGIN);
    const entry = {
      soldRowId: String(row.id),
      sku: String(row.sku || ""),
      orderId: best.orderId,
      score: best.score,
      reasons: [...best.reasons],
    };
    if (clear) {
      confident.push(entry);
      continue;
    }
    if (second && best.score - second.score < RUNNER_UP_MARGIN) entry.reasons.push("another order fits about as well");
    unsure.push(entry);
  }

  // One order is one sale: if confident matches claim the same order, none of them is sure.
  const claims = new Map();
  for (const match of confident) claims.set(match.orderId, [...(claims.get(match.orderId) || []), match]);
  const kept = [];
  for (const match of confident) {
    if (claims.get(match.orderId).length > 1) {
      unsure.push({ ...match, reasons: [...match.reasons, "more than one sold row fits this order"] });
    } else {
      kept.push(match);
    }
  }
  return { confident: kept, unsure, none };
}

module.exports = { matchSoldRows, titleSimilarity, CONFIDENT_DAYS, MAX_DAYS };
