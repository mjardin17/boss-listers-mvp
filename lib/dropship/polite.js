// lib/dropship/polite.js
// Polite page checks for Outpost Dropship. The idea matches the penny-deals
// monitor (robots.txt, crawl-delay, backoff after a block). That repo is not
// imported. A disallowed or blocked host is reported; nothing is invented
// in its place, and a block is not retried inside the backoff window.

const { safeFetch, UnsafeUrlError } = require("../safeFetch");

const USER_AGENT = "JardinsOutpostDropship/1.0 (+https://jardinsoutpost.pages.dev; supplier price check)";
const BLOCK_STATUS = new Set([401, 403, 429, 503]);
const BACKOFF_MS = [60 * 1000, 5 * 60 * 1000, 15 * 60 * 1000, 60 * 60 * 1000];
const ROBOTS_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_CRAWL_DELAY_SEC = 30;

const BLOCK_MARKERS = [/captcha/i, /robot check/i, /unusual traffic/i, /automated access/i, /access denied/i, /verify you are human/i];

function createPoliteMonitor({ fetchPage, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const robotsCache = new Map();
  const hosts = new Map();

  async function read(url, headers) {
    if (fetchPage) return fetchPage(url, headers);
    try {
      const res = await safeFetch(url, { headers, timeoutMs: 15000, maxBytes: 2 * 1024 * 1024 });
      return { status: res.status, text: res.body.toString("utf8"), finalUrl: res.finalUrl };
    } catch (err) {
      const reason = err instanceof UnsafeUrlError ? err.message : (err && err.message) || "request failed";
      return { status: 0, text: "", error: reason };
    }
  }

  function hostState(host) {
    if (!hosts.has(host)) hosts.set(host, { fails: 0, backoffUntil: 0, lastFetchAt: 0, crawlDelayMs: 0 });
    return hosts.get(host);
  }

  function noteBlock(host, at) {
    const state = hostState(host);
    state.fails += 1;
    const wait = BACKOFF_MS[Math.min(state.fails, BACKOFF_MS.length) - 1];
    state.backoffUntil = at + wait;
    return state;
  }

  function noteSuccess(host, at) {
    const state = hostState(host);
    state.fails = 0;
    state.backoffUntil = 0;
    state.lastFetchAt = at;
  }

  async function robotsFor(origin, at) {
    const cached = robotsCache.get(origin);
    if (cached && at - cached.at < ROBOTS_TTL_MS) return cached;
    const res = await read(`${origin}/robots.txt`, { "User-Agent": USER_AGENT, Accept: "text/plain" });
    let record;
    if (res.error) record = { readable: false, allows: () => false, crawlDelaySec: 0, reason: `robots.txt could not be read (${res.error})` };
    else if (res.status === 404) record = { readable: true, allows: () => true, crawlDelaySec: 0, reason: "no robots.txt" };
    else if (BLOCK_STATUS.has(res.status) || res.status === 0 || res.status >= 500) {
      record = { readable: false, allows: () => false, crawlDelaySec: 0, reason: `robots.txt returned HTTP ${res.status || "error"}` };
      noteBlock(new URL(origin).host, at);
    } else if (res.status >= 200 && res.status < 300) {
      const parsed = parseRobots(res.text || "");
      record = { readable: true, allows: (path) => robotsAllows(parsed, path), crawlDelaySec: parsed.crawlDelaySec, reason: "robots.txt read" };
    } else {
      record = { readable: false, allows: () => false, crawlDelaySec: 0, reason: `robots.txt returned HTTP ${res.status}` };
    }
    const stored = { at, ...record };
    robotsCache.set(origin, stored);
    return stored;
  }

  async function fetch(url) {
    let target;
    try { target = new URL(url); } catch { return { ok: false, status: "failed", reason: "That is not a usable URL", text: "" }; }
    if (target.protocol !== "https:") return { ok: false, status: "failed", reason: "Only https supplier pages are fetched", text: "" };
    const at = now();
    const state = hostState(target.host);
    if (state.backoffUntil > at) {
      return { ok: false, status: "failed", reason: `Backing off ${target.host} until ${new Date(state.backoffUntil).toISOString()} after a block`, text: "" };
    }
    const robots = await robotsFor(target.origin, at);
    if (!robots.readable) return { ok: false, status: "failed", reason: robots.reason, text: "" };
    if (!robots.allows(target.pathname)) {
      return { ok: false, status: "failed", reason: `robots.txt disallows ${target.pathname}`, text: "" };
    }
    const delay = Math.min(MAX_CRAWL_DELAY_SEC, Number(robots.crawlDelaySec) || 0) * 1000;
    state.crawlDelayMs = delay;
    if (delay && state.lastFetchAt && at - state.lastFetchAt < delay) {
      await sleep(delay - (at - state.lastFetchAt));
    }
    const res = await read(target.toString(), {
      "User-Agent": USER_AGENT,
      Accept: "text/html,application/xhtml+xml",
      "Accept-Language": "en-US,en;q=0.9",
    });
    const fetchedAt = now();
    if (res.error) {
      noteBlock(target.host, fetchedAt);
      return { ok: false, status: "failed", reason: res.error, text: "" };
    }
    const text = res.text || "";
    const shortBlock = text.length < 20000 && BLOCK_MARKERS.some((re) => re.test(text));
    if (BLOCK_STATUS.has(res.status) || shortBlock) {
      noteBlock(target.host, fetchedAt);
      return { ok: false, status: "failed", reason: shortBlock ? "blocked by the site (bot check)" : `HTTP ${res.status}`, text: "", httpStatus: res.status };
    }
    if (res.status < 200 || res.status >= 300) {
      return { ok: false, status: "failed", reason: `HTTP ${res.status}`, text, httpStatus: res.status };
    }
    noteSuccess(target.host, fetchedAt);
    return { ok: true, status: "ok", text, finalUrl: res.finalUrl || target.toString(), reason: null };
  }

  return { fetch, hostState, robotsFor, noteBlock };
}

/** @returns {{ rules: { agents: string[], allow: string[], disallow: string[] }[], crawlDelaySec: number }} */
function parseRobots(text) {
  const lines = String(text || "").split(/\r?\n/).map((line) => line.replace(/#.*$/, "").trim()).filter(Boolean);
  const groups = [];
  let current = null;
  let crawlDelaySec = 0;
  const start = () => {
    current = { agents: [], allow: [], disallow: [] };
    groups.push(current);
  };
  for (const line of lines) {
    const idx = line.indexOf(":");
    if (idx < 0) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (key === "user-agent") {
      if (!current || current.allow.length || current.disallow.length) start();
      current.agents.push(value.toLowerCase());
    } else if (key === "allow") {
      if (!current) start();
      current.allow.push(value);
    } else if (key === "disallow") {
      if (!current) start();
      current.disallow.push(value);
    } else if (key === "crawl-delay") {
      const n = Number(value);
      if (Number.isFinite(n) && n > crawlDelaySec) crawlDelaySec = n;
    }
  }
  return { rules: groups.filter((g) => g.agents.length), crawlDelaySec };
}

function robotsAllows(parsed, pathname, agent = "jardinsoutpostdropship") {
  const path = pathname || "/";
  const groups = parsed.rules || [];
  const specific = groups.filter((g) => g.agents.some((a) => a !== "*" && agent.includes(a.replace(/\*/g, ""))));
  const star = groups.filter((g) => g.agents.includes("*"));
  const chosen = specific.length ? specific : star;
  if (!chosen.length) return true;
  let winner = null;
  for (const group of chosen) {
    for (const rule of group.allow) consider(rule, true);
    for (const rule of group.disallow) consider(rule, false);
  }
  return winner ? winner.allow : true;

  function consider(rule, allow) {
    if (rule === "") return;
    if (!path.startsWith(rule)) return;
    if (!winner || rule.length > winner.length || (rule.length === winner.length && allow && !winner.allow)) {
      winner = { length: rule.length, allow };
    }
  }
}

module.exports = { createPoliteMonitor, parseRobots, robotsAllows, USER_AGENT, BACKOFF_MS };
