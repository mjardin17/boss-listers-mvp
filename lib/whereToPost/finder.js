// lib/whereToPost/finder.js
// THE GROUP FINDER — BossListers finds the best communities per item, live,
// ranked, with proof. Sources run only where their terms allow it (see
// termsStatus.js): Reddit official API (stopped without a confirmed
// license), Facebook via licensed public web search only, YouTube Data API
// with a key, TikTok curated defaults labeled unverified. Results are
// cached 7 days per item type; Refresh re-searches. Every entry carries a
// score, its evidence (member count, rule quote, link), a one-sentence
// rule, a Join link and the warm-up checklist. He joins himself — this
// module never joins, never logs in, never posts.

const { scoreCandidate } = require("./scoring");
const { readCache, writeCache, pruneCache, loadCache, saveCache, TTL_MS } = require("./cache");
const { termsReport } = require("./termsStatus");
const { warmupSteps } = require("./warmup");
const { classifyRulesText, TARGET_LABEL } = require("./rules");
const redditSource = require("./sources/reddit");
const facebookSource = require("./sources/facebookWeb");
const youtubeSource = require("./sources/youtube");
const tiktokSource = require("./sources/tiktokTags");
const { PRODUCT_TYPES } = require("./seed");

const TOP_PER_PLATFORM = 5;
const PLATFORM_LABEL = {
  reddit: "Reddit",
  facebook: "Facebook groups (public web results)",
  youtube: "YouTube channels",
  tiktok: "TikTok hashtags",
};

const productLabel = (type) => (PRODUCT_TYPES.find((p) => p.id === type) || { label: type }).label;

/** Search query per item: title first, then type/brand/franchise words. */
function buildItemQuery(item = {}) {
  const parts = [item.title, item.brand, item.set, item.character, item.franchise]
    .map((s) => String(s || "").trim())
    .filter(Boolean);
  if (parts.length) return parts.join(" ");
  return productLabel(item.type || "other");
}

/** Compose the WHY line from scoring evidence — real numbers only. */
function whyFromEvidence(candidate, scoreRes, verification) {
  const bits = [];
  const kw = scoreRes.evidence.find((e) => e.label === "keyword in name" && e.points > 0);
  if (kw) bits.push(`name matches “${kw.value}”`);
  const size = scoreRes.evidence.find((e) => e.label === "size");
  if (size && size.points > 0) bits.push(size.value);
  const selling = scoreRes.evidence.find((e) => e.label === "selling");
  if (selling) bits.push(`selling: ${selling.value}`);
  if (candidate.description && !kw) {
    const short = candidate.description.replace(/\s+/g, " ").slice(0, 120);
    if (short) bits.push(`“${short}”`);
  }
  if (verification) bits.push(verification);
  return bits.length ? bits.join(" · ") : "Matches this item's keywords.";
}

/** Shape one ranked entry for the output. */
function toEntry(candidate, { platform, item, now }) {
  const classification = candidate.classification || classifyRulesText(candidate.snippet || candidate.description || "");
  const keywords = [item.title, item.brand, item.set, item.character, item.franchise, productLabel(item.type)]
    .map((s) => String(s || "").trim())
    .filter(Boolean);
  const scoreRes = scoreCandidate({
    name: candidate.name,
    description: candidate.description || candidate.snippet || "",
    keywords,
    subscribers: candidate.subscribers ?? candidate.memberCount ?? null,
    postsPerDay: candidate.postsPerDay ?? null,
    selling: classification.postTarget,
    language: candidate.language || null,
    rulesCount: Number.isFinite(candidate.rules?.count) ? candidate.rules.count : null,
    rulesQuote: classification.quote || "",
  });
  const verification = candidate.verification || "";
  return {
    id: `${platform}:${candidate.url || candidate.name}`,
    platform,
    name: candidate.name,
    url: candidate.url,
    joinUrl: candidate.url,
    score: scoreRes.score,
    evidence: scoreRes.evidence,
    unknowns: scoreRes.unknowns,
    why: whyFromEvidence(candidate, scoreRes, verification),
    rulesSentence: classification.sentence,
    label: TARGET_LABEL[classification.postTarget],
    checkRulesFirst: classification.postTarget === "unknown",
    verification,
    source: candidate.source || platform,
    members: candidate.subscribers ?? candidate.memberCount ?? null,
    postsPerDay: candidate.postsPerDay ?? null,
    warmup: warmupSteps({ url: candidate.url, rules_note: classification.sentence }, { now }),
    joined: false,
  };
}

function rankTop(entries, limit = TOP_PER_PLATFORM) {
  return entries
    .slice()
    .sort((a, b) => b.score - a.score || (b.members || 0) - (a.members || 0))
    .slice(0, limit);
}

/**
 * Run every source once (no cache). Exported for tests with faked network.
 */
async function runFinder(item = {}, { now = new Date(), env = process.env, fetchImpl = fetch, requestGapMs = redditSource.REQUEST_GAP_MS } = {}) {
  const productType = item.type || "other";
  const query = buildItemQuery(item);
  const terms = termsReport(env);
  const sources = {};
  const byPlatform = {};

  // --- Reddit (official API, TERMS-GATED) ---
  try {
    const search = await redditSource.searchSubreddits({ query, env, fetchImpl });
    if (search.disabled) {
      sources.reddit = { ok: false, disabled: true, reason: search.reason, candidates: 0 };
    } else if (!search.ok) {
      sources.reddit = { ok: false, disabled: false, reason: search.reason, rateLimited: Boolean(search.rateLimited), candidates: 0 };
    } else {
      const tops = search.candidates.slice(0, redditSource.DETAILS_LIMIT);
      const entries = [];
      let rateLimited = false;
      for (const cand of tops) {
        const details = await redditSource.readSubreddit(cand.displayName, { token: search.token, env, fetchImpl, now, pauseMs: requestGapMs });
        if (details.rateLimited) {
          rateLimited = true;
          break; // respect the limit: keep what we already read, stop asking
        }
        if (!details.ok) {
          entries.push(toEntry({ ...cand, classification: classifyRulesText("") }, { platform: "reddit", item, now }));
          continue;
        }
        entries.push(
          toEntry(
            {
              ...cand,
              subscribers: details.subscribers,
              postsPerDay: details.postsPerDay,
              language: details.language || cand.language,
              description: details.description || cand.description,
              rules: details.rules,
              classification: details.rules.classification,
              verification: "read from Reddit's official API (rules, subscribers, activity)",
            },
            { platform: "reddit", item, now }
          )
        );
      }
      byPlatform.reddit = rankTop(entries);
      sources.reddit = {
        ok: true,
        disabled: false,
        searched: search.candidates.length,
        detailsRead: entries.length,
        rateLimited,
        reason: rateLimited ? "Rate limited mid-read — partial results shown, refresh later." : null,
      };
    }
  } catch (err) {
    sources.reddit = { ok: false, disabled: false, reason: `Reddit source failed: ${err && err.message}`, candidates: 0 };
  }

  // --- Facebook groups (public web results only, licensed search API) ---
  try {
    const got = await facebookSource.searchFacebookGroups({ item: { ...item, query }, env, fetchImpl });
    if (got.disabled) {
      sources.facebook = { ok: false, disabled: true, provider: null, reason: got.reason, candidates: 0 };
    } else if (!got.ok) {
      sources.facebook = { ok: false, disabled: false, provider: got.provider, reason: got.reason, candidates: 0 };
    } else {
      const entries = got.candidates.map((c) => toEntry(c, { platform: "facebook", item, now }));
      byPlatform.facebook = rankTop(entries);
      sources.facebook = { ok: true, disabled: false, provider: got.provider, query: got.query, candidates: got.candidates.length };
    }
  } catch (err) {
    sources.facebook = { ok: false, disabled: false, reason: `Facebook web search failed: ${err && err.message}`, candidates: 0 };
  }

  // --- YouTube channels (Data API with key) ---
  try {
    const got = await youtubeSource.searchChannels({ query, env, fetchImpl });
    if (got.disabled) {
      sources.youtube = { ok: false, disabled: true, reason: got.reason, candidates: 0 };
    } else if (!got.ok) {
      sources.youtube = { ok: false, disabled: false, reason: got.reason, rateLimited: Boolean(got.rateLimited), candidates: 0 };
    } else {
      const entries = got.candidates.map((c) =>
        toEntry({ ...c, verification: "read from YouTube Data API (public channel data)" }, { platform: "youtube", item, now })
      );
      byPlatform.youtube = rankTop(entries);
      sources.youtube = { ok: true, disabled: false, candidates: got.candidates.length };
    }
  } catch (err) {
    sources.youtube = { ok: false, disabled: false, reason: `YouTube source failed: ${err && err.message}`, candidates: 0 };
  }

  // --- TikTok (curated defaults, labeled unverified — no official API) ---
  try {
    const got = tiktokSource.tiktokSourceOutput(productType);
    const entries = got.candidates.map((c) => toEntry(c, { platform: "tiktok", item, now }));
    byPlatform.tiktok = rankTop(entries);
    sources.tiktok = { ok: true, disabled: false, curated: true, reason: got.note, windows: got.windows, disclosure: got.disclosure, candidates: got.candidates.length };
  } catch (err) {
    sources.tiktok = { ok: false, disabled: false, reason: `TikTok defaults failed: ${err && err.message}`, candidates: 0 };
  }

  const platforms = Object.entries(PLATFORM_LABEL)
    .map(([platform, label]) => ({ platform, label, entries: byPlatform[platform] || [] }))
    .filter((p) => p.entries.length > 0 || (sources[p.platform] && sources[p.platform].ok === false));

  return {
    ok: true,
    productType,
    productLabel: productLabel(productType),
    query,
    at: now.toISOString(),
    terms: { checkedAt: terms.checkedAt, provider: terms.provider },
    sources,
    platforms,
    note: "Join links open the community — you join yourself and tap “I joined”. Nothing here posts automatically.",
  };
}

/**
 * Cached finder: results live 7 days per item type; refresh re-searches.
 * @param {object} item {type,title,brand,set,character,franchise}
 * @param {object} opts {now, refresh, env, fetchImpl, cacheIo}
 */
async function findCommunities(item = {}, opts = {}) {
  const { now = new Date(), refresh = false, env = process.env, fetchImpl = fetch, cacheIo } = opts;
  const productType = item.type || "other";
  const io = cacheIo || { load: loadCache, save: saveCache };

  let cache = { entries: {} };
  try {
    cache = await io.load();
  } catch {
    cache = { entries: {} };
  }

  if (!refresh) {
    const hit = readCache(cache, productType, { now });
    if (hit && hit.value) return { ...hit.value, cached: true, cachedAt: hit.at, ttlDays: TTL_MS / (24 * 60 * 60 * 1000) };
  }

  const result = await runFinder(item, { now, env, fetchImpl });
  try {
    const next = writeCache(cache, productType, result, { now });
    await io.save(pruneCache(next, { now }));
  } catch {
    // cache is an optimization — a failed save never breaks the search
  }
  return { ...result, cached: false, cachedAt: null, ttlDays: TTL_MS / (24 * 60 * 60 * 1000) };
}

module.exports = { findCommunities, runFinder, buildItemQuery, toEntry, rankTop, TOP_PER_PLATFORM, PLATFORM_LABEL };
