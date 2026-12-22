"use strict";

function score(deal) {
  if (deal.discountPercent != null && Number.isFinite(Number(deal.discountPercent))) return Number(deal.discountPercent);
  if (deal.moneyOff != null && Number.isFinite(Number(deal.moneyOff)) && Number(deal.faceValue) > 0) return Number(deal.moneyOff) / Number(deal.faceValue) * 100;
  return -1;
}
function bestFirst(a, b) {
  return score(b) - score(a) || (Number(b.moneyOff) || 0) - (Number(a.moneyOff) || 0) || String(a.title).localeCompare(String(b.title));
}
function rankDeals(deals = [], { now = Date.now() } = {}) {
  const current = [], older = [];
  for (const deal of deals) {
    const ageDays = deal.postedAt ? Math.max(0, Math.floor((now - Date.parse(deal.postedAt)) / 86400000)) : null;
    const expired = Boolean(deal.expiresAt && Date.parse(deal.expiresAt) < now);
    const isOld = Boolean(deal.soldOut) || expired || ageDays != null && ageDays > 14;
    const item = { ...deal, ageDays, expired, older: isOld };
    (isOld ? older : current).push(item);
  }
  return {
    moneyOff: current.filter((deal) => deal.type === "money-off").sort(bestFirst),
    bonusCards: current.filter((deal) => deal.type === "bonus-card").sort(bestFirst),
    pointsOrCashback: current.filter((deal) => deal.type === "points-cashback").sort(bestFirst),
    older: older.sort((a, b) => (Date.parse(b.postedAt || 0) || 0) - (Date.parse(a.postedAt || 0) || 0)),
  };
}
module.exports = { rankDeals, bestFirst, score };
