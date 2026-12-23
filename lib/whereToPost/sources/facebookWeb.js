// lib/whereToPost/sources/facebookWeb.js
// Facebook groups: there is NO official group-search API, so this source
// reads PUBLIC web results only, through a licensed search API. Every hit
// is labeled "found on the web, verify before joining".
//
// It never logs into Facebook, never fetches facebook.com itself, never
// reads private group content, never joins or posts. DuckDuckGo's HTML
// endpoint is deliberately NOT used (robots.txt/ToS disallow automated
// queries) — the provider is whichever licensed key the operator set:
// BRAVE_API_KEY, TAVILY_API_KEY, SERPAPI_API_KEY, or GOOGLE_API_KEY+GOOGLE_CSE_ID.

const { classifyRulesText } = require("../rules");
const { detectSearchProvider } = require("../termsStatus");

const VERIFICATION = "found on the web, verify before joining";

/** "<item> buy sell trade facebook group" — the query shape from the job. */
function buildQuery(item = {}) {
  const term = String(item.title || item.query || item.type || "").trim();
  const typeLabel = String(item.typeLabel || item.type || "").trim();
  const base = term || typeLabel;
  return `${base} buy sell trade facebook group`.trim();
}

async function runProvider(provider, query, { env = process.env, fetchImpl = fetch } = {}) {
  if (provider === "brave") {
    const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=10`;
    const res = await fetchImpl(url, { headers: { Accept: "application/json", "X-Subscription-Token": env.BRAVE_API_KEY } });
    if (!res.ok) return { ok: false, reason: `Brave search HTTP ${res.status}` };
    const json = await res.json();
    const results = (json?.web?.results || []).map((r) => ({ title: r.title || "", url: r.url || "", snippet: r.description || "" }));
    return { ok: true, results };
  }
  if (provider === "tavily") {
    const res = await fetchImpl("https://api.tavily.com/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ api_key: env.TAVILY_API_KEY, query, max_results: 10 }),
    });
    if (!res.ok) return { ok: false, reason: `Tavily HTTP ${res.status}` };
    const json = await res.json();
    const results = (json?.results || []).map((r) => ({ title: r.title || "", url: r.url || "", snippet: r.content || "" }));
    return { ok: true, results };
  }
  if (provider === "serpapi") {
    const url = `https://serpapi.com/search.json?engine=google&q=${encodeURIComponent(query)}&api_key=${encodeURIComponent(env.SERPAPI_API_KEY)}`;
    const res = await fetchImpl(url, { headers: { Accept: "application/json" } });
    if (!res.ok) return { ok: false, reason: `SerpAPI HTTP ${res.status}` };
    const json = await res.json();
    const results = (json?.organic_results || []).map((r) => ({ title: r.title || "", url: r.link || "", snippet: r.snippet || "" }));
    return { ok: true, results };
  }
  if (provider === "google_cse") {
    const url = `https://www.googleapis.com/customsearch/v1?key=${encodeURIComponent(env.GOOGLE_API_KEY)}&cx=${encodeURIComponent(env.GOOGLE_CSE_ID)}&num=10&q=${encodeURIComponent(query)}`;
    const res = await fetchImpl(url, { headers: { Accept: "application/json" } });
    if (!res.ok) return { ok: false, reason: `Google CSE HTTP ${res.status}` };
    const json = await res.json();
    const results = (json?.items || []).map((r) => ({ title: r.title || "", url: r.link || "", snippet: r.snippet || "" }));
    return { ok: true, results };
  }
  return { ok: false, reason: `unknown search provider: ${provider}` };
}

/** Member count from a public snippet — null (unknown) when not stated. */
function parseMemberCount(text) {
  const m = String(text || "").match(/([\d][\d.,]*\s*[KMB]?)\s*(?:members|people|member)\b/i);
  if (!m) return null;
  const raw = m[1].replace(/[,\s]/g, "");
  const mult = /k$/i.test(raw) ? 1e3 : /m$/i.test(raw) ? 1e6 : /b$/i.test(raw) ? 1e9 : 1;
  const n = parseFloat(raw) * mult;
  return Number.isFinite(n) ? Math.round(n) : null;
}

function parsePrivacy(text) {
  const s = String(text || "");
  if (/private group/i.test(s)) return "private";
  if (/public group/i.test(s)) return "public";
  return null;
}

/** Turn public search results into candidates. Facebook URLs only. */
function parseFacebookResults(results = []) {
  const out = [];
  for (const r of results) {
    const url = String(r.url || "");
    if (!/facebook\.com\/groups\//i.test(url)) continue;
    const name = String(r.title || "")
      .replace(/\s*[|\-–]\s*Facebook\s*$/i, "")
      .replace(/^Facebook\s*[|\-–]\s*/i, "")
      .trim();
    if (!name) continue;
    const snippet = String(r.snippet || "");
    out.push({
      name,
      url: url.split("?")[0],
      memberCount: parseMemberCount(snippet),
      privacy: parsePrivacy(snippet),
      language: /\b(english|en|us|usa)\b|united states/i.test(snippet) ? "en" : null,
      snippet,
      classification: classifyRulesText(snippet),
      verification: VERIFICATION,
      source: "public_web_results",
    });
  }
  return out;
}

/**
 * Search public web results for Facebook groups about the item.
 * With no licensed search key: disabled with the exact key to add (no
 * scraping fallback, no invented results).
 */
async function searchFacebookGroups({ item = {}, env = process.env, fetchImpl = fetch } = {}) {
  const provider = detectSearchProvider(env);
  if (!provider) {
    return {
      ok: false,
      disabled: true,
      provider: null,
      reason:
        "No licensed search API key configured. Add BRAVE_API_KEY (free tier ~2,000/month), TAVILY_API_KEY, SERPAPI_API_KEY or GOOGLE_API_KEY+GOOGLE_CSE_ID to enable Facebook group discovery. DuckDuckGo scraping is not used (its terms disallow automated queries).",
      candidates: [],
    };
  }
  const query = buildQuery(item);
  const got = await runProvider(provider, query, { env, fetchImpl });
  if (!got.ok) return { ok: false, disabled: false, provider, reason: got.reason, candidates: [] };
  return { ok: true, provider, query, candidates: parseFacebookResults(got.results) };
}

module.exports = {
  VERIFICATION,
  buildQuery,
  runProvider,
  parseMemberCount,
  parsePrivacy,
  parseFacebookResults,
  searchFacebookGroups,
};
