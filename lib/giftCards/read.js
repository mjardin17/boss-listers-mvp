"use strict";

const { fetchPageRetry } = require("../research/http");
const { parseFeed } = require("./parse");

const FEEDS = [
  { id: "slickdeals-search", label: "Slickdeals · newest", url: "https://slickdeals.net/newsearch.php?q=gift+card&searcharea=deals&searchin=first&rss=1" },
  { id: "slickdeals-popular", label: "Slickdeals · popular", url: "https://slickdeals.net/newsearch.php?q=gift+card&searcharea=deals&searchin=first&rss=1&mode=popdeals" },
  { id: "doctor-of-credit", label: "Doctor of Credit", url: "https://www.doctorofcredit.com/category/gift-cards/feed/" },
];

async function readFeed(feed, { fetchPageRetry: fetchRetry = fetchPageRetry, now = Date.now() } = {}) {
  const response = await fetchRetry(feed.url, {}, { tries: 1, pauseMs: 0 });
  if (!response?.ok) return { ok: false, error: String(response?.reason || "Feed could not be read.").slice(0, 180), deals: [], checkedAt: new Date(now).toISOString() };
  const deals = parseFeed(response.text, { feedId: feed.id, feedUrl: response.url || feed.url, now });
  return { ok: true, error: null, deals, checkedAt: new Date(now).toISOString() };
}
module.exports = { FEEDS, readFeed };
