// lib/research/http.js
// One polite public-page fetch for the product finder. Free public pages only, no keys, no logins, no cookies.
// A blocked or failing page returns { ok: false, reason } and the caller skips that source; nothing is ever invented in its place.
const HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  "Accept-Language": "en-US,en;q=0.9",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
};
const TIMEOUT_MS = 20000;

// Amazon answers a flagged request with a short "automated access" page and HTTP 200, so the body is checked too.
const BLOCK_MARKERS = [/automated access to amazon data/i, /api-services-support@amazon\.com/i, /Type the characters you see in this image/i, /captcha/i];

async function fetchPage(url, { fetchImpl = fetch, timeoutMs = TIMEOUT_MS, headers = {}, redirect = "follow" } = {}) {
  let res;
  try {
    res = await fetchImpl(url, { headers: { ...HEADERS, ...headers }, redirect, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    return { ok: false, reason: `request failed: ${err && err.name === "TimeoutError" ? "timed out" : (err && err.message) || "error"}` };
  }
  if (res.status >= 300 && res.status < 400 && redirect === "manual") {
    const location = res.headers && res.headers.get ? res.headers.get("location") : null;
    let redirectUrl = null;
    try { if (location) redirectUrl = new URL(location, url).toString(); } catch {}
    return { ok: false, reason: "redirect", status: res.status, redirectUrl, url };
  }
  if (!res.ok) return { ok: false, reason: `HTTP ${res.status}`, status: res.status };
  let text;
  try { text = await res.text(); } catch (err) { return { ok: false, reason: "response could not be read" }; }
  // Real product pages are big; a short page that carries a block marker is a block page.
  if (text.length < 20000 && BLOCK_MARKERS.some((re) => re.test(text))) return { ok: false, reason: "blocked by the site (bot check)", status: res.status };
  return { ok: true, text, status: res.status, url };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Retries a blocked page once or twice after a pause. Not a way around a block: it only rides out a rate limit.
async function fetchPageRetry(url, opts = {}, { tries = 2, pauseMs = 4000 } = {}) {
  let last;
  for (let i = 0; i < tries; i++) {
    last = await fetchPage(url, opts);
    if (last.ok || (last.status && last.status !== 503 && last.status !== 429 && !/blocked/.test(last.reason))) return last;
    if (i < tries - 1) await sleep(pauseMs);
  }
  return last;
}

module.exports = { fetchPage, fetchPageRetry, sleep, HEADERS };
