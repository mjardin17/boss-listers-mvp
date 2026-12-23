"use strict";
// lib/demandFactory/learn.js
// Learn loop: record which ideas sold and feed the ranking so the next
// batch favors winners. Needs 5 sales before saying anything — with fewer
// than 5 sales the loop reports "not enough data" and changes nothing.

const MIN_SALES_TO_LEARN = 5;

function recordSale({ ideaId, productId, amount, soldAt } = {}) {
  if (!ideaId && !productId) return { ok: false, error: "ideaId or productId is required" };
  const n = Number(amount);
  if (!Number.isFinite(n) || n < 0) return { ok: false, error: "amount must be a number, 0 or more" };
  return {
    ok: true,
    sale: {
      ideaId: ideaId || null,
      productId: productId || null,
      amount: Math.round(n * 100) / 100,
      soldAt: soldAt || new Date().toISOString(),
    },
  };
}

// Summarize sales per idea. Returns { enough, sales, byIdea, winners }.
// `enough` is false until 5 sales exist; winners is empty until then.
function summarizeSales(sales = []) {
  const byIdea = {};
  for (const s of sales) {
    const key = s.ideaId || s.productId || "unknown";
    if (!byIdea[key]) byIdea[key] = { ideaId: s.ideaId || null, productId: s.productId || null, sales: 0, revenue: 0 };
    byIdea[key].sales += 1;
    byIdea[key].revenue = Math.round((byIdea[key].revenue + Number(s.amount || 0)) * 100) / 100;
  }
  const rows = Object.values(byIdea).sort((a, b) => b.sales - a.sales || b.revenue - a.revenue);
  const enough = sales.length >= MIN_SALES_TO_LEARN;
  return {
    enough,
    sales: sales.length,
    byIdea: rows,
    winners: enough ? rows.filter((r) => r.sales > 0) : [],
    note: enough
      ? "Enough sales to learn from. Winners are favored in the next ranking."
      : `Not enough data yet (${sales.length} of ${MIN_SALES_TO_LEARN} sales). Nothing is claimed until ${MIN_SALES_TO_LEARN} sales exist.`,
  };
}

// Boost ideas that match a winner niche. Only called when enough data exists.
function boostIdeas(ideas = [], summary) {
  if (!summary || !summary.enough) return ideas;
  const winnerNiches = new Set(summary.winners.map((w) => w.ideaId).filter(Boolean));
  return ideas.map((idea) => {
    const boost = winnerNiches.has(idea.id) ? 1 : 0;
    return { ...idea, learnBoost: boost, learnNote: boost ? "Favored: this idea has sold." : null };
  });
}

module.exports = { MIN_SALES_TO_LEARN, recordSale, summarizeSales, boostIdeas };
