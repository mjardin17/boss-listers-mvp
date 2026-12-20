"use strict";

const { fetchPageRetry } = require("../research/http");
const { parseFeed } = require("./parse");

// For Josh's personal use only. Public or paid use requires permission from each publisher first.
const FEEDS = [
  { id: "danny-deal-guru", label: "Danny the Deal Guru", url: "https://dannydealguru.com/feed/" },
  { id: "frequent-miler", label: "Frequent Miler", url: "https://frequentmiler.com/feed/" },
  { id: "miles-to-memories", label: "Miles to Memories", url: "https://milestomemories.com/feed/full" },
  { id: "hip2save", label: "Hip2Save", url: "https://hip2save.com/feed/" },
  { id: "dealnews", label: "DealNews", url: "https://www.dealnews.com/?rss=1" },
  { id: "doctor-of-credit", label: "Doctor of Credit", url: "https://www.doctorofcredit.com/feed/" },
];

async function readFeed(feed, { fetchPageRetry: fetchRetry = fetchPageRetry, now = Date.now() } = {}) {
  const response = await fetchRetry(feed.url, {}, { tries: 1, pauseMs: 0 });
  if (!response?.ok) return { ok: false, error: String(response?.reason || "Feed could not be read.").slice(0, 180), deals: [], checkedAt: new Date(now).toISOString() };
  const deals = parseFeed(response.text, { feedId: feed.id, feedUrl: response.url || feed.url, sourceName: feed.label, now });
  return { ok: true, error: null, deals, checkedAt: new Date(now).toISOString() };
}
module.exports = { FEEDS, readFeed };
