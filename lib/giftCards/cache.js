"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { FEEDS, readFeed } = require("./read");
const { rankDeals } = require("./rank");
const REFRESH_MS = 6 * 60 * 60 * 1000;
const DEFAULT_FILE = path.join(process.cwd(), ".gift-card-deals-cache.json");
const inflight = new Map();
function filePath(env = process.env) { return env.GIFT_CARD_DEALS_CACHE_FILE || DEFAULT_FILE; }
function loadCache(file = DEFAULT_FILE) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed && parsed.feeds && typeof parsed.feeds === "object" ? parsed : { feeds: {} };
  } catch { return { feeds: {} }; }
}
function saveCache(cache, file = DEFAULT_FILE) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(cache), { mode: 0o600 });
  fs.renameSync(temporary, file);
}
function isDue(state, now) {
  const last = Date.parse(state?.lastAttemptAt || "");
  return !Number.isFinite(last) || now - last >= REFRESH_MS;
}
function publicFeed(feed, state) {
  return {
    id: feed.id, label: feed.label,
    status: state?.status === "ok" ? "ok" : state?.status === "checking" ? "unavailable" : state?.status || "unavailable",
    error: state?.error || (state?.status === "checking" ? "Last refresh did not finish." : null),
    checkedAt: state?.checkedAt || state?.lastAttemptAt || null,
    lastGoodAt: state?.lastGoodAt || null,
    dealCount: Array.isArray(state?.lastGoodDeals) ? state.lastGoodDeals.length : 0,
  };
}
async function updateGiftCardDeals({ now = Date.now(), file = filePath(), fetchFeed = readFeed, feeds = FEEDS } = {}) {
  const nowMs = typeof now === "number" ? now : new Date(now).getTime();
  const cache = loadCache(file);
  const due = feeds.filter((feed) => isDue(cache.feeds[feed.id], nowMs));
  if (due.length) {
    for (const feed of due) {
      const old = cache.feeds[feed.id] || {};
      cache.feeds[feed.id] = { ...old, lastAttemptAt: new Date(nowMs).toISOString(), status: "checking", error: null };
    }
    saveCache(cache, file);
    const results = await Promise.all(due.map(async (feed) => {
      try { return { feed, result: await fetchFeed(feed, { now: nowMs }) }; }
      catch (error) { return { feed, result: { ok: false, error: String(error?.message || "Feed request failed.").slice(0, 180), deals: [], checkedAt: new Date(nowMs).toISOString() } }; }
    }));
    for (const { feed, result } of results) {
      const state = cache.feeds[feed.id] || {};
      if (result?.ok) {
        state.status = "ok"; state.error = null; state.checkedAt = result.checkedAt || new Date(nowMs).toISOString();
        state.lastGoodAt = state.checkedAt; state.lastGoodDeals = Array.isArray(result.deals) ? result.deals : [];
      } else {
        state.status = "failed"; state.error = String(result?.error || "Feed could not be read.").slice(0, 180);
        state.checkedAt = result?.checkedAt || new Date(nowMs).toISOString();
        state.lastGoodDeals = Array.isArray(state.lastGoodDeals) ? state.lastGoodDeals : [];
      }
      cache.feeds[feed.id] = state;
    }
    saveCache(cache, file);
  }
  const allDeals = feeds.flatMap((feed) => (cache.feeds[feed.id]?.lastGoodDeals || []).map((deal) => ({ ...deal, feedId: feed.id })));
  const ranked = rankDeals(allDeals, { now: nowMs });
  return { ok: true, feeds: feeds.map((feed) => publicFeed(feed, cache.feeds[feed.id])), ...ranked, checkedAt: new Date(nowMs).toISOString() };
}
function getGiftCardDeals(options = {}) {
  const key = options.file || filePath();
  if (inflight.has(key)) return inflight.get(key);
  const promise = updateGiftCardDeals(options).finally(() => inflight.delete(key));
  inflight.set(key, promise);
  return promise;
}
module.exports = { REFRESH_MS, DEFAULT_FILE, filePath, loadCache, saveCache, isDue, updateGiftCardDeals, getGiftCardDeals };
