// lib/whereToPost/termsStatus.js
// Terms check for every live-search source used by the Group Finder
// (checked 2026-12-22 against each platform's published terms). The finder
// only runs a source whose terms allow it; anything blocked stays disabled
// and says why. Nothing here is a legal opinion — it records what the
// published terms said on the date checked so the UI can show it.
//
// REDDIT — STOPPED (needs a license for this use):
//   * Data API Terms s3.1 (last revised 2026-07-20): commercial use, research
//     above rate limits, or any use not expressly permitted needs a separate
//     agreement with Reddit. Reddit's help centre defines commercial use as
//     "any use of our services by a business or on behalf of a business or as
//     part of a monetized product or service" — BossListers is that.
//   * New public API requests closed 2026-10-31; access removal starts
//     2027-01-12; remaining public access ends March 2027. OAuth mandatory,
//     100 queries/minute per approved client, descriptive User-Agent.
//   * Responsible Builder Policy: explicit approval required before accessing
//     any Reddit data through the API; scraping without an authorized
//     agreement violates Reddit's rules.
//   => The reddit source ships DISABLED by default and only runs when the
//      operator sets REDDIT_DATA_API_APPROVED=yes together with credentials,
//      i.e. they confirm they hold Reddit's approval. Otherwise it reports
//      the license requirement and stops.
//
// YOUTUBE DATA API v3 — ALLOWED (free quota):
//   * Free; 10,000 units/day plus separate buckets (100 search.list/day,
//     100 videos.insert/day). Commercial applications may use it subject to
//     the YouTube API Services Terms: no long-term bulk storage beyond the
//     allowed windows, no reselling data, no building competing datasets, no
//     circumventing quota (e.g. multiple projects). Checked 2026-12-22.
//
// FACEBOOK GROUPS — NO OFFICIAL API:
//   * There is no official group-search API. Only PUBLIC web results are
//     read (name, member count, privacy, public rules text) through a
//     licensed search API, always labeled "found on the web, verify before
//     joining". Never logs in, never reads private content, never joins or
//     posts. DuckDuckGo's HTML endpoint is NOT used (its robots.txt/ToS
//     disallow automated queries).
//
// WEB SEARCH PROVIDER — which one is used:
//   * BRAVE_API_KEY (Brave Search API, free tier ~2,000 queries/month), or
//   * TAVILY_API_KEY (Tavily, free tier ~1,000 queries/month), or
//   * SERPAPI_API_KEY (SerpAPI, free tier ~100 queries/month), or
//   * GOOGLE_API_KEY + GOOGLE_CSE_ID (Google Programmable Search, free
//     100 queries/day).
//   Whichever key is present is reported in `provider`. With no key the
//   Facebook source is disabled and says exactly which key to add.
//
// TIKTOK — NO OFFICIAL HASHTAG/SOUND API for normal accounts:
//   * Hashtag and posting-window ideas are curated defaults from the
//     research, clearly labeled "unverified". Verified TikTok policy that IS
//     enforced in captions: commercial content disclosure on, promotional
//     videos labeled, no "link in bio to buy" for TikTok Shop creators.

const CHECKED_AT = "2026-12-22";

const REDDIT_REASON =
  "Reddit's Data API Terms (s3.1, revised 2026-07-20) require a separate agreement with Reddit for commercial use, and new public API requests closed on 2026-10-31. BossListers counts as commercial use, so this source is stopped until Reddit approval/license is confirmed. Set REDDIT_DATA_API_APPROVED=yes only if you hold that approval.";

const SOURCES = {
  reddit: {
    id: "reddit",
    label: "Reddit (official Data API)",
    status: "blocked_license_required",
    allowed: false,
    reason: REDDIT_REASON,
    needsEnv: ["REDDIT_CLIENT_ID", "REDDIT_CLIENT_SECRET", "REDDIT_DATA_API_APPROVED=yes"],
    docs: [
      "https://redditinc.com/policies/data-api-terms",
      "https://www.reddit.com/wiki/dev/api/",
    ],
  },
  facebook: {
    id: "facebook",
    label: "Facebook groups (public web results only)",
    status: "no_official_api",
    allowed: true, // allowed only via licensed web search of public pages
    reason:
      "Facebook offers no group-search API. BossListers reads only public web search results (name, member count, privacy, public rules text) through a licensed search API and labels every hit 'found on the web, verify before joining'. It never logs in, never reads private content, never joins or posts.",
    needsEnv: ["BRAVE_API_KEY or TAVILY_API_KEY or SERPAPI_API_KEY or GOOGLE_API_KEY+GOOGLE_CSE_ID"],
    docs: ["https://www.facebook.com/policies/pages_groups_events/"],
  },
  youtube: {
    id: "youtube",
    label: "YouTube Data API v3 (channels by keyword)",
    status: "allowed_quota",
    allowed: true,
    reason:
      "Free quota: 10,000 units/day with 100 search.list calls/day. Commercial use allowed under the YouTube API Services Terms — no long-term bulk storage, no reselling data, no quota circumvention.",
    needsEnv: ["YOUTUBE_API_KEY"],
    docs: ["https://developers.google.com/youtube/terms/api-services-terms-of-service"],
  },
  tiktok: {
    id: "tiktok",
    label: "TikTok (hashtags/sounds — curated defaults)",
    status: "curated_unverified",
    allowed: true,
    reason:
      "No official hashtag/sound API exists for normal accounts, so tag and window ideas are curated defaults from the research, labeled 'unverified'. Verified policy (commercial disclosure, no 'link in bio to buy' for TikTok Shop creators) is enforced in the caption checklist.",
    needsEnv: [],
    docs: ["https://seller-university.tiktok.com/"],
  },
  websearch: {
    id: "websearch",
    label: "Web search (for Facebook public groups)",
    status: "key_needed",
    allowed: false,
    reason:
      "A licensed search API is required. DuckDuckGo's HTML endpoint is not used (robots.txt/ToS disallow automated queries). Add BRAVE_API_KEY, TAVILY_API_KEY, SERPAPI_API_KEY or GOOGLE_API_KEY+GOOGLE_CSE_ID.",
    needsEnv: ["BRAVE_API_KEY"],
    docs: ["https://brave.com/search/api/"],
  },
};

/** Which licensed web-search provider the environment provides, if any. */
function detectSearchProvider(env = process.env) {
  if (String(env.BRAVE_API_KEY || "").trim()) return "brave";
  if (String(env.TAVILY_API_KEY || "").trim()) return "tavily";
  if (String(env.SERPAPI_API_KEY || "").trim()) return "serpapi";
  if (String(env.GOOGLE_API_KEY || "").trim() && String(env.GOOGLE_CSE_ID || "").trim()) return "google_cse";
  return null;
}

/** Public terms report for the UI and API responses. */
function termsReport(env = process.env) {
  const provider = detectSearchProvider(env);
  const sources = Object.values(SOURCES).map((s) => {
    if (s.id === "websearch") {
      return {
        ...s,
        status: provider ? "configured" : "key_needed",
        allowed: Boolean(provider),
        provider,
        reason: provider
          ? `Using ${provider} (licensed search API) to read public web results for Facebook groups.`
          : s.reason,
      };
    }
    if (s.id === "reddit") {
      const approved = String(env.REDDIT_DATA_API_APPROVED || "").trim() === "yes";
      const hasCreds = Boolean(String(env.REDDIT_CLIENT_ID || "").trim() && String(env.REDDIT_CLIENT_SECRET || "").trim());
      return {
        ...s,
        status: approved && hasCreds ? "operator_acknowledged" : "blocked_license_required",
        allowed: approved && hasCreds,
        reason:
          approved && hasCreds
            ? "Operator confirmed Reddit approval and supplied credentials — running within Reddit's rate limits (100 QPM, OAuth, descriptive User-Agent)."
            : s.reason,
      };
    }
    if (s.id === "youtube") {
      const hasKey = Boolean(String(env.YOUTUBE_API_KEY || "").trim());
      return {
        ...s,
        status: hasKey ? "configured" : "key_needed",
        allowed: hasKey,
        reason: hasKey ? s.reason : "YOUTUBE_API_KEY is not set — the YouTube source is disabled until you add a free Google Cloud API key.",
      };
    }
    return s;
  });
  return { checkedAt: CHECKED_AT, provider, sources };
}

module.exports = { SOURCES, CHECKED_AT, termsReport, detectSearchProvider, REDDIT_REASON };
