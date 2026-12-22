// lib/intake/soldComps.js
// SoldComps.io price source for graded cards (PSA / BGS / CGC / SGC, grades 10/9/8/7).
//
// Free tier: 2,000 credits/month, no credit card.
//   - 20 credits per search + 1 credit per sale returned (20 if nothing sold).
//   - Up to 200 sales per request, 90-day history, eBay US/UK/DE.
//   - Commercial use allowed on every plan including Free.
//   - Requires attribution when showing data to people: "Sold data by SoldComps.io"
//     with a followed link to https://www.soldcomps.io/
//
// Joshua creates the account and types SOLDCOMPS_API_KEY himself (sh_live_…).
// Never ask for the key in chat, never log it.
//
// Terms verified 2026-12-20 from https://www.soldcomps.io/terms:
//   - Commercial use allowed on all plans including Free (section 3).
//   - AI agents and automation explicitly allowed (section 9).
//   - Don't present results as an official eBay valuation or appraisal (section 3).
//   - One free account per person/company (section 2).
//
// PSA price guide fallback: PSA has no public API for automated reading of its
// price guide (web interface only), so it is skipped. Reported below.

import fs from "node:fs";
import path from "node:path";

const BASE_URL = "https://www.soldcomps.io/v1";
const ENDPOINT = `${BASE_URL}/sold`;
const GRADERS = ["PSA", "BGS", "CGC", "SGC"];
const GRADES = ["10", "9", "8", "7"];
// 2,000 credits/month free tier. Keep a safety margin so we stop before the limit.
const MONTHLY_CREDIT_LIMIT = 2000;
const CREDIT_SAFETY_MARGIN = 200;
const USABLE_CREDITS = MONTHLY_CREDIT_LIMIT - CREDIT_SAFETY_MARGIN; // 1,800
// Each search costs 20 credits + 1 per sale returned. With limit=1 that is 21
// credits per lookup: about 85 lookups on the 1,800 usable credits.
// Summary stats (median, range, count) use ALL matching sales (up to 200) no
// matter how small `limit` is, so we request 1 sale and read median/low/high/
// count from `stats`, never from `items`.
const DEFAULT_LIMIT = 1;
const MAX_CREDITS_PER_SEARCH = 20 + DEFAULT_LIMIT; // 21

// Persisted credit tracking (local JSON, git-ignored like intake data).
let creditState = null;
let creditStatePath = null;

function creditFilePath() {
  if (creditStatePath) return creditStatePath;
  const intakeFile = process.env.INTAKE_FILE;
  creditStatePath = intakeFile
    ? path.join(path.dirname(intakeFile), "soldcomps-credits.json")
    : path.join(process.cwd(), "data", "soldcomps-credits.json");
  return creditStatePath;
}

function loadCreditState() {
  if (creditState) return creditState;
  try {
    const parsed = JSON.parse(fs.readFileSync(creditFilePath(), "utf8"));
    const now = new Date();
    const firstOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const lastReset = parsed.lastReset ? new Date(parsed.lastReset) : null;
    if (!lastReset || lastReset < firstOfMonth) {
      creditState = { used: 0, lastReset: firstOfMonth.toISOString() };
    } else {
      creditState = { used: parsed.used || 0, lastReset: parsed.lastReset };
    }
  } catch {
    creditState = { used: 0, lastReset: new Date().toISOString() };
  }
  return creditState;
}

function saveCreditState() {
  try {
    fs.mkdirSync(path.dirname(creditFilePath()), { recursive: true });
    fs.writeFileSync(creditFilePath(), JSON.stringify(creditState, null, 2));
  } catch { /* best-effort persistence */ }
}

function creditsRemaining() {
  return Math.max(0, USABLE_CREDITS - loadCreditState().used);
}

function recordCredits(charged) {
  loadCreditState().used += charged;
  saveCreditState();
}

function money(value) {
  if (value == null || !Number.isFinite(value)) return null;
  return Math.round(value * 100) / 100;
}

function median(values) {
  if (!values.length) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function withoutOutliers(values) {
  if (values.length < 4) return values;
  const center = median(values);
  if (center == null) return values;
  const mad = median(values.map((v) => Math.abs(v - center)));
  if (mad == null || mad === 0) return values.filter((v) => v === center);
  const limit = 3 * 1.4826 * mad;
  const inliers = values.filter((v) => Math.abs(v - center) <= limit);
  return inliers.length ? inliers : values;
}

function robustMedian(values) {
  const inliers = withoutOutliers(values);
  return median(inliers);
}

function buildKeyword({ name, set, cardNumber, grader, grade }) {
  const parts = [];
  if (name) parts.push(String(name));
  if (set) parts.push(String(set));
  if (cardNumber) parts.push(String(cardNumber));
  parts.push(`${grader} ${grade}`);
  return parts.join(" ");
}

function unavailableResult(grader, grade, explanation, error, creditsCharged = 0) {
  return {
    source: "soldcomps", grader, grade, status: "unavailable",
    market: null, low: null, high: null, count: 0, window_days: 90,
    newest_sale: null, oldest_sale: null, credits_charged: creditsCharged,
    explanation, error,
  };
}

async function soldCompsGrade({ fields, grader, grade, fetchImpl = fetch }) {
  const apiKey = process.env.SOLDCOMPS_API_KEY;
  if (!apiKey) {
    return unavailableResult(grader, grade,
      "Off: SOLDCOMPS_API_KEY is not configured. Joshua creates a free SoldComps.io account and types the key himself.",
      null);
  }

  const remaining = creditsRemaining();
  if (remaining <= MAX_CREDITS_PER_SEARCH) {
    return unavailableResult(grader, grade,
      `Monthly SoldComps credit limit reached (${loadCreditState().used} of ${MONTHLY_CREDIT_LIMIT} used). No more lookups this cycle.`,
      "monthly_limit_reached");
  }

  const keyword = buildKeyword({ ...fields, grader, grade });
  const url = new URL(ENDPOINT);
  url.searchParams.set("q", keyword);
  url.searchParams.set("site", "EBAY_US");
  url.searchParams.set("days", "90");
  url.searchParams.set("limit", String(DEFAULT_LIMIT));

  let response;
  try {
    response = await fetchImpl(url, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(15000),
    });
  } catch (error) {
    return unavailableResult(grader, grade,
      `SoldComps lookup unavailable: ${String(error && error.message ? error.message : error).slice(0, 200)}`,
      String(error && error.message ? error.message : error).slice(0, 200));
  }

  if (!response.ok) {
    const status = response.status;
    let message = `SoldComps returned HTTP ${status}.`;
    if (status === 401 || status === 403) {
      message = "Invalid SoldComps API key.";
    } else if (status === 429) {
      message = "SoldComps rate limit exceeded.";
    }
    return unavailableResult(grader, grade, message, message);
  }

  let data;
  try {
    data = await response.json();
  } catch (error) {
    return unavailableResult(grader, grade,
      `SoldComps returned an invalid response: ${String(error && error.message ? error.message : error).slice(0, 200)}`,
      String(error && error.message ? error.message : error).slice(0, 200));
  }

  const creditsCharged = Number(data && data.credits && data.credits.charged ? data.credits.charged : 0);
  recordCredits(creditsCharged);

  const stats = data && data.stats ? data.stats : {};
  const items = Array.isArray(data && data.items) ? data.items : [];

  // All sale dates returned (items are capped by limit=1, but stats cover ALL
  // matching sales up to 200).
  const saleDates = items
    .map((sale) => (sale && typeof sale.sold_at === "string" ? sale.sold_at : null))
    .filter((d) => d != null)
    .sort();

  // Preferred path: summary stats cover every matching sale, so the median is
  // the stats median — not a median of the single returned item.
  const statsMedian = Number(stats && stats.median);
  const statsLow = Number(stats && stats.low);
  const statsHigh = Number(stats && stats.high);
  const statsCount = Number(stats && stats.count);
  const useStats = Number.isFinite(statsMedian) && statsMedian > 0;

  if (useStats) {
    return {
      source: "soldcomps", grader, grade, status: "price_available",
      market: money(statsMedian),
      low: Number.isFinite(statsLow) && statsLow > 0 ? money(statsLow) : null,
      high: Number.isFinite(statsHigh) && statsHigh > 0 ? money(statsHigh) : null,
      count: Number.isFinite(statsCount) && statsCount > 0 ? statsCount : 0,
      window_days: Number(data && data.window_days ? data.window_days : 90),
      newest_sale: saleDates[saleDates.length - 1] || null,
      oldest_sale: saleDates[0] || null,
      credits_charged: creditsCharged,
      explanation: `Stats from SoldComps.io cover all matching sales in the last 90 days (${items.length} sale(s) returned with this request; ${statsCount || 0} total counted by the API). Median of completed sold prices (junk sales excluded by SoldComps).`,
      error: null,
    };
  }

  // Legacy fallback: compute from the returned items. Only used if the API
  // ever omits stats; never the primary path.
  const cleanSales = items.filter((sale) =>
    !Array.isArray(sale.flags) || sale.flags.length === 0
  ).map((sale) => ({
    price: Number(sale && sale.sold_price && sale.sold_price.value),
    currency: String(sale && sale.sold_price && sale.sold_price.currency || "USD").toUpperCase(),
    sold_at: typeof sale && typeof sale.sold_at === "string" ? sale.sold_at : null,
  })).filter((sale) =>
    sale.price !== null && sale.currency === "USD"
  );

  const prices = cleanSales.map((s) => s.price);

  if (prices.length === 0) {
    return unavailableResult(grader, grade,
      `No completed sales found for ${grader} ${grade} in the last 90 days.`,
      null, creditsCharged);
  }

  return {
    source: "soldcomps", grader, grade, status: "price_available",
    market: money(robustMedian(prices)),
    low: money(Math.min(...prices)),
    high: money(Math.max(...prices)),
    count: prices.length,
    window_days: Number(data && data.window_days ? data.window_days : 90),
    newest_sale: saleDates[saleDates.length - 1] || null,
    oldest_sale: saleDates[0] || null,
    credits_charged: creditsCharged,
    explanation: `${prices.length} completed sale${prices.length !== 1 ? "s" : ""} in the last 90 days (legacy items fallback). Median of sold prices (junk sales excluded).`,
    error: null,
  };
}

/** Free balance check: GET /v1/usage costs no credits. */
async function usageStatus({ fetchImpl = fetch } = {}) {
  const apiKey = process.env.SOLDCOMPS_API_KEY;
  if (!apiKey) {
    return { ok: false, error: "Off: SOLDCOMPS_API_KEY is not configured. Joshua creates a free SoldComps.io account and types the key himself.", used: 0, limit: MONTHLY_CREDIT_LIMIT, remaining: 0, pctUsed: 0 };
  }
  let response;
  try {
    response = await fetchImpl(`${BASE_URL}/usage`, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
      signal: AbortSignal.timeout(15000),
    });
  } catch (error) {
    return { ok: false, error: `SoldComps usage check unavailable: ${String(error && error.message ? error.message : error).slice(0, 200)}`, used: 0, limit: MONTHLY_CREDIT_LIMIT, remaining: 0, pctUsed: 0 };
  }
  if (!response.ok) {
    return { ok: false, error: `SoldComps usage endpoint returned HTTP ${response.status}.`, used: 0, limit: MONTHLY_CREDIT_LIMIT, remaining: 0, pctUsed: 0 };
  }
  let data;
  try {
    data = await response.json();
  } catch (error) {
    return { ok: false, error: `SoldComps usage returned an invalid response: ${String(error && error.message ? error.message : error).slice(0, 200)}`, used: 0, limit: MONTHLY_CREDIT_LIMIT, remaining: 0, pctUsed: 0 };
  }
  const used = Number(data && (data.used != null ? data.used : data.credits && data.credits.used) || 0);
  const limit = Number(data && (data.limit != null ? data.limit : data.credits && data.credits.limit) || MONTHLY_CREDIT_LIMIT);
  const remaining = Math.max(0, limit - used);
  return {
    ok: true,
    used,
    limit,
    remaining,
    pctUsed: limit > 0 ? Math.round((used / limit) * 100) : 0,
    error: null,
  };
}

async function soldCompsAllGrades({ fields, fetchImpl = fetch }) {
  const out = {};
  for (const grader of GRADERS) {
    out[grader] = out[grader] || {};
    for (const grade of GRADES) {
      out[grader][grade] = await soldCompsGrade({ fields, grader, grade, fetchImpl });
    }
  }
  return out;
}

function creditStatus() {
  const state = loadCreditState();
  return {
    used: state.used,
    limit: MONTHLY_CREDIT_LIMIT,
    remaining: creditsRemaining(),
    usable: USABLE_CREDITS,
    pctUsed: Math.round((state.used / MONTHLY_CREDIT_LIMIT) * 100),
  };
}

function attribution() {
  return '<a href="https://www.soldcomps.io/">Sold data by SoldComps.io</a>';
}

function psaPriceGuideNote() {
  return "PSA price guide values are not available through a public API for automated reading (PSA's price guide is a web interface only). Skipping this fallback.";
}

export {
  soldCompsGrade,
  soldCompsAllGrades,
  creditStatus,
  usageStatus,
  attribution,
  psaPriceGuideNote,
  GRADERS,
  GRADES,
  DEFAULT_LIMIT,
  MAX_CREDITS_PER_SEARCH,
};
