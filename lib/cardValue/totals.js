"use strict";

function numeric(value) {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  const result = Number(value);
  return Number.isFinite(result) && result >= 0 ? result : null;
}
function rowValue(row) {
  const price = numeric(row.market_price);
  const count = Math.max(0, Number(row.on_hand) || 0);
  return price === null ? null : Math.round(price * count * 100) / 100;
}
function sumRows(rows) {
  const priced = rows.filter((row) => numeric(row.market_price) !== null && Number(row.on_hand) > 0);
  if (!priced.length) return { total: null, countedCards: 0 };
  return { total: Math.round(priced.reduce((sum, row) => sum + rowValue(row), 0) * 100) / 100, countedCards: priced.length };
}
function groupDaily(snapshots = []) {
  const days = new Map();
  for (const row of snapshots) {
    if (!row.snapshot_date) continue;
    if (!days.has(row.snapshot_date)) days.set(row.snapshot_date, []);
    days.get(row.snapshot_date).push(row);
  }
  return [...days.entries()].map(([date, rows]) => ({ date, rows, ...sumRows(rows) })).sort((a, b) => a.date.localeCompare(b.date));
}
function matchIdentity(row) {
  return row.product_id == null || !row.sub_type_name ? null : `${row.product_id}\u0000${row.sub_type_name}`;
}
function compareSnapshots(previous, current) {
  if (!previous || !current) return null;
  const oldRows = new Map(previous.rows.map((row) => [String(row.card_id), row]));
  const newRows = new Map(current.rows.map((row) => [String(row.card_id), row]));
  let priceChange = 0;
  let addedCardsValue = 0;
  let removedCardsValue = 0;
  let addedCopiesValue = 0;
  let removedCopiesValue = 0;
  let newlyPricedValue = 0;
  let newlyUnpricedValue = 0;
  for (const [id, next] of newRows) {
    const old = oldRows.get(id);
    const newValue = rowValue(next);
    if (!old) { if (newValue != null) addedCardsValue += newValue; continue; }
    const oldValue = rowValue(old);
    const oldIdentity = matchIdentity(old);
    const newIdentity = matchIdentity(next);
    if (oldIdentity === null && newIdentity !== null && oldValue === null && newValue !== null) {
      newlyPricedValue += newValue;
      continue;
    }
    if (oldIdentity !== null && newIdentity === null && oldValue !== null && newValue === null) {
      newlyUnpricedValue += oldValue;
      continue;
    }
    if (oldIdentity !== newIdentity) {
      if (oldValue != null) removedCardsValue += oldValue;
      if (newValue != null) addedCardsValue += newValue;
      continue;
    }
    const oldPrice = numeric(old.market_price);
    const newPrice = numeric(next.market_price);
    if (oldPrice === null && newPrice !== null) { newlyPricedValue += newValue || 0; continue; }
    if (oldPrice !== null && newPrice === null) { newlyUnpricedValue += oldValue || 0; continue; }
    if (oldPrice === null || newPrice === null) continue;
    const oldCount = Math.max(0, Number(old.on_hand) || 0);
    const newCount = Math.max(0, Number(next.on_hand) || 0);
    priceChange += (newPrice - oldPrice) * oldCount;
    const copyDeltaValue = newPrice * (newCount - oldCount);
    if (copyDeltaValue >= 0) addedCopiesValue += copyDeltaValue;
    else removedCopiesValue += Math.abs(copyDeltaValue);
  }
  for (const [id, old] of oldRows) {
    if (newRows.has(id)) continue;
    const oldValue = rowValue(old);
    if (oldValue != null) removedCardsValue += oldValue;
  }
  const totalChange = previous.total == null || current.total == null ? null : Math.round((current.total - previous.total) * 100) / 100;
  const sameCardPriceChange = Math.round(priceChange * 100) / 100;
  const netInventoryAndCoverage = Math.round((addedCardsValue - removedCardsValue + addedCopiesValue - removedCopiesValue + newlyPricedValue - newlyUnpricedValue) * 100) / 100;
  return {
    fromDate: previous.date,
    toDate: current.date,
    totalChange,
    sameCardPriceChange,
    addedCardsValue: Math.round(addedCardsValue * 100) / 100,
    removedCardsValue: Math.round(removedCardsValue * 100) / 100,
    addedCopiesValue: Math.round(addedCopiesValue * 100) / 100,
    removedCopiesValue: Math.round(removedCopiesValue * 100) / 100,
    newlyPricedValue: Math.round(newlyPricedValue * 100) / 100,
    newlyUnpricedValue: Math.round(newlyUnpricedValue * 100) / 100,
    netInventoryAndCoverage,
  };
}
function snapshotAtOrBefore(days, targetDate) {
  return [...days].reverse().find((day) => day.date <= targetDate) || null;
}
function dateMinus(date, amount) {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() - amount);
  return value.toISOString().slice(0, 10);
}
function statusCopy(match, snapshot) {
  if (snapshot?.market_price != null) return "market price, any condition";
  if (match?.message) return match.message;
  if (match?.match_status === "needs_pick") return "Pick the exact card";
  if (match?.match_status === "unsupported") return match.message || "No free price for this card";
  if (match?.match_status === "source_error") return "TCGCSV set data could not be read; try on the next sync";
  if (match?.match_status === "no_match") return "No exact TCGCSV card match";
  return "No price";
}
function buildDashboard({ cards = [], matches = [], snapshots = [] } = {}) {
  const days = groupDaily(snapshots);
  const latest = days.at(-1) || null;
  const latestRows = new Map((latest?.rows || []).map((row) => [String(row.card_id), row]));
  const matchesByCard = new Map(matches.map((row) => [String(row.card_id), row]));
  const currentCards = cards.map((card) => {
    const cardId = String(card.id);
    const snapshot = latestRows.get(cardId) || null;
    const match = matchesByCard.get(cardId) || null;
    const price = snapshot ? numeric(snapshot.market_price) : null;
    const onHand = Math.max(0, Number(card.on_hand) || 0);
    const total = price == null ? null : Math.round(price * onHand * 100) / 100;
    return {
      cardId,
      name: card.fields?.player || card.fields?.name || cardId,
      game: card.fields?.cardGame || card.fields?.sport || "Trading card",
      set: card.fields?.set || "Set unknown",
      cardNumber: card.fields?.cardNumber == null ? "" : String(card.fields.cardNumber),
      onHand,
      marketPrice: price,
      total,
      status: statusCopy(match, snapshot),
      matchStatus: match?.match_status || "not_synced",
      choices: match?.match_status === "needs_pick" ? match.choices || [] : [],
      selectedProductId: match?.product_id ?? null,
      selectedSubTypeName: match?.sub_type_name ?? null,
      counted: price !== null && onHand > 0,
    };
  });
  const countedCards = currentCards.filter((card) => card.counted).length;
  const totalToday = latest?.total ?? null;
  const latestDate = latest?.date || null;
  const compare = (daysAgo) => {
    if (!latest) return null;
    const previous = snapshotAtOrBefore(days.slice(0, -1), dateMinus(latest.date, daysAgo));
    return compareSnapshots(previous, latest);
  };
  return {
    totalToday,
    latestDate,
    latestCapturedAt: latest?.rows?.[0]?.captured_at || null,
    countedCards,
    notCountedCards: Math.max(0, cards.length - countedCards),
    totalCards: cards.length,
    startedToday: days.length === 1,
    history: days.map(({ date, total, countedCards: count }) => ({ date, total, countedCards: count })),
    changes: { yesterday: compare(1), days7: compare(7), days30: compare(30) },
    cards: currentCards,
  };
}
module.exports = { numeric, rowValue, sumRows, groupDaily, compareSnapshots, buildDashboard };
