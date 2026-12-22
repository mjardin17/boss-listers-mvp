// lib/priceConsensus.js
// Source consensus for one price slot (raw, PSA 10, PSA 9, ...).
//
// Rules (from the job spec):
//   (1) keep each source's value, date, sample size and terms flag
//   (2) drop sources older than 90 days or with fewer than 3 sales
//   (3) consensus = weighted median (own sales & sold-comps weigh most,
//       asking prices and guide values least; weights editable)
//   (4) confidence: High (3+ agreeing sources), Medium (2 sources or wide
//       spread), Low (1 source), None (blank — never guess)
//   (5) show the spread ("$40 to $55 across 3 sources") and flag
//       disagreements over 30% as "sources disagree, check by hand"
//   (6) subtract nothing for fees inside the price; fees stay a separate line
//   (7) the sources array feeds the "where this number came from" list

const MAX_AGE_DAYS = 90;
const MIN_SALES = 3;
const DISAGREE_PCT = 0.30;

function median(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Weighted median: sort by value, walk cumulative weight to the halfway point. */
function weightedMedian(items) {
  const valid = items.filter((item) => item.value != null && Number.isFinite(item.value) && item.value > 0 && item.weight > 0);
  if (!valid.length) return null;
  const sorted = valid.slice().sort((a, b) => a.value - b.value);
  const totalWeight = sorted.reduce((sum, item) => sum + item.weight, 0);
  const half = totalWeight / 2;
  let running = 0;
  for (let i = 0; i < sorted.length; i++) {
    const item = sorted[i];
    running += item.weight;
    if (running > half) return item.value;
    if (running === half && i + 1 < sorted.length) return (item.value + sorted[i + 1].value) / 2;
  }
  return sorted[sorted.length - 1].value;
}

function money(value) {
  if (value == null || !Number.isFinite(value)) return null;
  return Math.round(value * 100) / 100;
}

function ageDays(dateString, now = Date.now()) {
  if (!dateString) return null;
  const t = new Date(dateString).getTime();
  return Number.isFinite(t) ? Math.max(0, (now - t) / 86400000) : null;
}

/**
 * consensusForSlot({ sources, slot, now, maxAgeDays, minSales })
 *
 * sources: array of { name, label, weight, value, date, salesCount, windowDays,
 *   terms, explanation, status } as returned by plugin fetch() (adapted by the
 *   caller — see consensus.adapt).
 *
 * Returns { value, confidence, spread, spreadPct, disagree, sources, count,
 *   methodology, error }
 */
function consensusForSlot({ sources = [], slot, now = Date.now(), maxAgeDays = MAX_AGE_DAYS, minSales = MIN_SALES } = {}) {
  const considered = [];
  const dropped = [];

  for (const source of sources) {
    if (source.status === "off") {
      dropped.push({ ...source, reason: "source is turned off" });
      continue;
    }
    if (source.status !== "price_available" || source.value == null || source.value <= 0) {
      dropped.push({ ...source, reason: source.error || "no price" });
      continue;
    }
    const age = ageDays(source.date, now);
    if (age != null && age > maxAgeDays) {
      dropped.push({ ...source, reason: `older than ${maxAgeDays} days (${age != null ? Math.round(age) : "?"} days old)` });
      continue;
    }
    // Fewer than 3 sales: only drop when a sample size is actually known.
    // Guide/asking/market sources report no sales count — they stay eligible
    // but carry low weight and are labelled as non-sale data.
    if (source.salesCount != null && source.salesCount < minSales) {
      dropped.push({ ...source, reason: `only ${source.salesCount} sale${source.salesCount !== 1 ? "s" : ""} (need ${minSales}+)` });
      continue;
    }
    considered.push({ ...source, ageDays: age == null ? null : Math.round(age * 10) / 10 });
  }

  const value = weightedMedian(considered);
  const values = considered.map((s) => s.value);
  const min = values.length ? Math.min(...values) : null;
  const max = values.length ? Math.max(...values) : null;
  const spreadPct = value && min != null && max != null && min > 0 ? (max - min) / value : null;
  const disagree = spreadPct != null && spreadPct > DISAGREE_PCT;

  let confidence;
  let confidenceReason;
  if (considered.length === 0) {
    confidence = "None";
    confidenceReason = "No usable sources for this slot.";
  } else if (considered.length === 1) {
    confidence = "Low";
    confidenceReason = "One source only — treat as a rough signal.";
  } else if (considered.length === 2) {
    confidence = "Medium";
    confidenceReason = "Two sources agree (or spread is wide enough that a third would change the call).";
  } else {
    confidence = disagree ? "Medium" : "High";
    confidenceReason = disagree
      ? "3+ sources but they disagree by more than 30% — check by hand."
      : "3+ agreeing sources.";
  }

  let methodology;
  if (considered.length) {
    methodology = `${considered.length} source${considered.length !== 1 ? "s" : ""} after dropping ${dropped.length} stale or thin source${
      dropped.length !== 1 ? "s" : ""
    }. Weighted median (weights: own sales & sold comps highest, asking & guide values lowest).`;
  } else {
    methodology = "No usable sources for this slot.";
  }

  return {
    slot,
    value: money(value),
    confidence,
    confidenceReason,
    spread: min != null && max != null ? [money(min), money(max)] : null,
    spreadPct: spreadPct != null ? Math.round(spreadPct * 1000) / 10 : null,
    disagree,
    sources: considered.map((s) => ({
      name: s.name,
      label: s.label,
      value: s.value,
      date: s.date || null,
      salesCount: s.salesCount || null,
      weight: s.weight || 0,
      terms: s.terms || {},
      explanation: s.explanation || "",
    })),
    dropped: dropped.map((d) => ({ name: d.name, label: d.label, reason: d.reason })),
    count: considered.length,
    methodology,
  };
}

module.exports = { consensusForSlot, weightedMedian, MAX_AGE_DAYS, MIN_SALES, DISAGREE_PCT };
