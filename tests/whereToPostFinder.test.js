const test = require("node:test");
const assert = require("node:assert/strict");

const { scoreCandidate } = require("../lib/whereToPost/scoring");
const { runFinder, findCommunities, buildItemQuery, TOP_PER_PLATFORM } = require("../lib/whereToPost/finder");
const redditSource = require("../lib/whereToPost/sources/reddit");
const facebookSource = require("../lib/whereToPost/sources/facebookWeb");
const youtubeSource = require("../lib/whereToPost/sources/youtube");
const tiktokSource = require("../lib/whereToPost/sources/tiktokTags");
const { readCache, writeCache, TTL_MS } = require("../lib/whereToPost/cache");

const NOW = new Date("2026-12-23T12:00:00.000Z");

// --- helpers: one fake fetch that routes by URL, counts calls ---------------

function jsonRes(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) };
}

function makeFetch(routes) {
  const calls = [];
  const fn = async (url) => {
    calls.push(String(url));
    for (const [re, body] of routes) {
      if (re.test(String(url))) return typeof body === "function" ? body(url) : jsonRes(body);
    }
    return jsonRes({ error: "not stubbed" }, 404);
  };
  fn.calls = calls;
  return fn;
}

const subredditSearchFixture = {
  data: {
    children: [
      { data: { display_name: "HotWheels", title: "Hot Wheels", public_description: "All things Hot Wheels diecast", subscribers: 145000, lang: "en" } },
      { data: { display_name: "hotwheelstors", title: "HW Tors", public_description: "small", subscribers: 320, lang: "en" } },
      { data: { display_name: "EmptySub", title: "Empty", public_description: "", subscribers: null, lang: null } },
    ],
  },
};

const rulesFixture = {
  data: {
    rules: [
      { short_name: "No sales posts", description: "Sales posts are prohibited outside the monthly Trade & Sale thread." },
      { short_name: "Be kind", description: "Be kind." },
    ],
  },
};

const newFixture = (now) => {
  // 10 posts, one every 6 hours → 54h (2.25 days) span → 10/2.25 = 4.4 posts/day
  const times = [];
  for (let i = 0; i < 10; i++) times.push(now.getTime() / 1000 - i * 6 * 3600);
  return { data: { children: times.map((t) => ({ data: { created_utc: t } })) } };
};

// ---------------------------------------------------------------------------
// Terms gate: Reddit stops without confirmed approval — no request at all
// ---------------------------------------------------------------------------

test("Reddit source is stopped without approval and makes zero requests", async () => {
  const fetchImpl = makeFetch([[/./, () => jsonRes({}, 200)]]);
  const got = await redditSource.searchSubreddits({ query: "pokemon card", env: {}, fetchImpl });
  assert.equal(got.disabled, true);
  assert.match(got.reason, /separate agreement|commercial/i);
  assert.equal(fetchImpl.calls.length, 0, "no Reddit request may fire without approval");
  const gate = redditSource.isRedditEnabled({});
  assert.equal(gate.enabled, false);
  const approved = redditSource.isRedditEnabled({ REDDIT_CLIENT_ID: "a", REDDIT_CLIENT_SECRET: "b", REDDIT_DATA_API_APPROVED: "yes" });
  assert.equal(approved.enabled, true);
});

test("Reddit finder source reports the license stop instead of results", async () => {
  const result = await runFinder({ type: "pokemon_card", title: "Charizard" }, { now: NOW, env: {}, fetchImpl: makeFetch([]), requestGapMs: 0 });
  assert.equal(result.sources.reddit.disabled, true);
  assert.match(result.sources.reddit.reason, /Data API Terms/i);
  assert.equal(result.sources.reddit.candidates || 0, 0);
});

// ---------------------------------------------------------------------------
// Reddit parsing (network faked): rules, subscribers, real activity math
// ---------------------------------------------------------------------------

test("Reddit enabled: parses search, rules classification, subscribers and real posts/day", async () => {
  const env = { REDDIT_CLIENT_ID: "id", REDDIT_CLIENT_SECRET: "sec", REDDIT_DATA_API_APPROVED: "yes" };
  const fetchImpl = makeFetch([
    [/api\/v1\/access_token/, { access_token: "tok", expires_in: 3600 }],
    [/subreddits\/search/, subredditSearchFixture],
    [/r\/HotWheels\/about\/rules/, rulesFixture],
    [/r\/HotWheels\/new/, newFixture(NOW)],
    [/r\/HotWheels\/about\.json/, { data: { subscribers: 145000, lang: "en", public_description: "diecast talk", active_user_count: 400 } }],
    [/r\/\w+\/about\/rules/, { data: { rules: [] } }],
    [/r\/\w+\/new/, newFixture(NOW)],
    [/r\/\w+\/about\.json/, { data: { subscribers: 320, lang: "en" } }],
  ]);

  const search = await redditSource.searchSubreddits({ query: "hot wheels", env, fetchImpl });
  assert.equal(search.ok, true);
  assert.equal(search.candidates.length, 3);
  assert.equal(search.candidates[0].subscribers, 145000);

  const details = await redditSource.readSubreddit("HotWheels", { token: search.token, env, fetchImpl, now: NOW, pauseMs: 0 });
  assert.equal(details.ok, true);
  assert.equal(details.subscribers, 145000);
  assert.equal(details.rules.count, 2);
  assert.equal(details.rules.classification.postTarget, "no"); // "Sales posts are prohibited..."
  // Real activity math: 10 posts over a 54h span = 4.4/day — computed, not invented.
  assert.equal(details.postsPerDay, 4.4);

  // postsPerDay returns null (unknown) when there is not enough spread.
  assert.equal(redditSource.parsePostsPerDay({ data: { children: [{ data: { created_utc: 1000 } }] } }, { now: NOW }), null);
  assert.equal(
    redditSource.parsePostsPerDay(
      { data: { children: [{ data: { created_utc: 2000 } }, { data: { created_utc: 1900 } }] } },
      { now: NOW }
    ),
    null,
    "two posts 100 seconds apart are not a daily rate"
  );
});

// ---------------------------------------------------------------------------
// Facebook: no official API — licensed web search only, verify-before-join
// ---------------------------------------------------------------------------

test("Facebook source without a search key is disabled with the exact key to add", async () => {
  const fetchImpl = makeFetch([[/./, () => jsonRes({}, 200)]]);
  const got = await facebookSource.searchFacebookGroups({ item: { title: "comic" }, env: {}, fetchImpl });
  assert.equal(got.disabled, true);
  assert.match(got.reason, /BRAVE_API_KEY/);
  assert.match(got.reason, /DuckDuckGo/i, "must say DDG scraping is not used");
  assert.equal(fetchImpl.calls.length, 0);
});

test("Facebook source with Brave key parses public group results and labels them verify-first", async () => {
  const env = { BRAVE_API_KEY: "brv" };
  const fetchImpl = makeFetch([
    [
      /api\.search\.brave\.com/,
      {
        web: {
          results: [
            { title: "Comic Book Collectors | Facebook", url: "https://www.facebook.com/groups/comicbookcollectors/", description: "Public Group · 84,500 members · Rules in the About tab" },
            { title: "Original Comic Art Collectors - Facebook", url: "https://www.facebook.com/groups/originalart/?ref=share", description: "Public Group, 12K members" },
            { title: "Not a group", url: "https://example.com/page", description: "ignore me" },
          ],
        },
      },
    ],
  ]);
  const got = await facebookSource.searchFacebookGroups({ item: { title: "Amazing Fantasy comic" }, env, fetchImpl });
  assert.equal(got.ok, true);
  assert.equal(got.provider, "brave");
  assert.match(got.query, /buy sell trade facebook group/i, "query shape from the job");
  assert.equal(got.candidates.length, 2, "only facebook.com/groups URLs");
  assert.equal(got.candidates[0].name, "Comic Book Collectors", "Facebook suffix stripped");
  assert.equal(got.candidates[0].memberCount, 84500, "member count read from the public snippet");
  assert.equal(got.candidates[0].privacy, "public");
  assert.equal(got.candidates[1].memberCount, 12000, "K suffix parsed");
  assert.equal(got.candidates[0].verification, "found on the web, verify before joining");
  // Missing numbers stay null → shown as unknown, never invented.
  const bare = facebookSource.parseFacebookResults([{ title: "Mystery Group | Facebook", url: "https://www.facebook.com/groups/mystery", snippet: "A group." }]);
  assert.equal(bare[0].memberCount, null);
  assert.equal(bare[0].privacy, null);
});

// ---------------------------------------------------------------------------
// YouTube + TikTok sources
// ---------------------------------------------------------------------------

test("YouTube source needs a key; with a key it parses channels and shows unknown size", async () => {
  const off = await youtubeSource.searchChannels({ query: "pokemon", env: {}, fetchImpl: makeFetch([]) });
  assert.equal(off.disabled, true);
  assert.match(off.reason, /YOUTUBE_API_KEY/);

  const env = { YOUTUBE_API_KEY: "k" };
  const fetchImpl = makeFetch([
    [
      /googleapis\.com\/youtube/,
      {
        items: [
          { id: { channelId: "UC1" }, snippet: { title: "Card Kingdom", description: "pokemon card breaks", defaultLanguage: "en" } },
          { id: { channelId: "UC2" }, snippet: { title: "Diecast Daily", description: "hot wheels hunts" } },
        ],
      },
    ],
  ]);
  const got = await youtubeSource.searchChannels({ query: "pokemon card", env, fetchImpl });
  assert.equal(got.ok, true);
  assert.equal(got.candidates.length, 2);
  assert.equal(got.candidates[0].url, "https://www.youtube.com/channel/UC1");
  assert.equal(got.candidates[0].subscribers, null, "search.list has no counts — unknown, not invented");
});

test("TikTok source is curated, labeled unverified, and carries the disclosure rule", () => {
  const got = tiktokSource.tiktokSourceOutput("book");
  assert.match(got.note, /unverified/i);
  assert.deepEqual(got.candidates.map((c) => c.name), ["#BookTok"]);
  assert.match(got.disclosure, /Promotional content/);
  assert.match(got.disclosure, /link in bio to buy/);
  assert.ok(got.candidates.every((c) => c.verification.includes("unverified")));
  assert.equal(got.candidates[0].subscribers, null, "tag size unknown");
  assert.deepEqual(tiktokSource.tiktokSourceOutput("pokemon_card").candidates.map((c) => c.name), ["#CardTok", "#PokeTok"]);
});

// ---------------------------------------------------------------------------
// Scoring: evidence only from real numbers; missing → unknown
// ---------------------------------------------------------------------------

test("scoring: real numbers earn points, missing numbers show unknown and earn none", () => {
  const full = scoreCandidate({
    name: "Hot Wheels Collectors",
    description: "Hot wheels buys and sales",
    keywords: ["hot wheels", "red barbara"],
    subscribers: 50000,
    postsPerDay: 12,
    selling: "thread_only",
    language: "en",
    rulesCount: 12,
    rulesQuote: "sale thread only",
  });
  assert.equal(full.unknowns.length, 0);
  // 12 (name kw) + 6 (desc kw) + 12 (50k size) + 10 (12/day) + 6 (thread_only) + 5 (en) - 3 (12 rules)
  assert.equal(full.score, 48);
  assert.ok(full.evidence.some((e) => e.label === "size" && e.value.includes("50,000")));
  assert.ok(full.evidence.some((e) => e.label === "rule strictness" && e.points === -3));

  const bare = scoreCandidate({ name: "Mystery", keywords: ["pokemon"] });
  assert.ok(bare.unknowns.includes("subscribers"));
  assert.ok(bare.unknowns.includes("activity"));
  assert.ok(bare.unknowns.includes("language"));
  const sizeEv = bare.evidence.find((e) => e.label === "size");
  assert.equal(sizeEv.value, "unknown");
  assert.equal(sizeEv.points, 0, "unknown earns no points");
  assert.ok(bare.score <= 40, "no numbers, no high score");
  assert.ok(!JSON.stringify(bare).match(/\b\d{3,}\b.*subscribers/i), "no invented subscriber counts");
});

test("scoring ranks a keyword-matching, selling-allowed community above an unrelated quiet one", () => {
  const a = scoreCandidate({ name: "Pokemon Card Buy Sell Trade", keywords: ["pokemon card"], subscribers: 20000, postsPerDay: 8, selling: "yes", language: "en" });
  const b = scoreCandidate({ name: "Knitting Circle", keywords: ["pokemon card"], subscribers: 500, postsPerDay: 0.2, selling: "unknown", language: null });
  assert.ok(a.score > b.score);
});

// ---------------------------------------------------------------------------
// Finder output shape: top 5, why, join link, rules, warm-up
// ---------------------------------------------------------------------------

test("finder returns top 5 per platform with why, join link, one-sentence rule and warm-up", async () => {
  const env = { YOUTUBE_API_KEY: "k", BRAVE_API_KEY: "b" };
  const fetchImpl = makeFetch([
    [/api\.search\.brave\.com/, { web: { results: Array.from({ length: 8 }, (_, i) => ({ title: `Hot Wheels Group ${i} | Facebook`, url: `https://www.facebook.com/groups/hwg${i}`, description: `Public Group · ${1000 * (i + 1)} members` })) } }],
    [/googleapis\.com\/youtube/, { items: Array.from({ length: 8 }, (_, i) => ({ id: { channelId: `UC${i}` }, snippet: { title: `Diecast channel ${i}`, description: "hot wheels" } })) }],
    // reddit stays disabled (env has no approval)
  ]);
  const result = await runFinder({ type: "hot_wheels", title: "Red Barbarian" }, { now: NOW, env, fetchImpl, requestGapMs: 0 });

  const fb = result.platforms.find((p) => p.platform === "facebook");
  assert.equal(fb.entries.length, TOP_PER_PLATFORM, "capped at top 5");
  assert.equal(result.sources.facebook.provider, "brave");
  for (const e of fb.entries) {
    assert.ok(e.why.length > 0);
    assert.ok(e.joinUrl.startsWith("https://www.facebook.com/groups/"));
    assert.ok(e.rulesSentence.length > 0);
    assert.equal(e.warmup.length, 4);
    assert.equal(e.verification, "found on the web, verify before joining");
    assert.ok(Number.isFinite(e.score));
    assert.ok(e.evidence.length > 0);
  }
  // Ranking by score: biggest member counts first (same keywords → size decides).
  assert.ok(fb.entries[0].members >= fb.entries[fb.entries.length - 1].members);

  const yt = result.platforms.find((p) => p.platform === "youtube");
  assert.equal(yt.entries.length, TOP_PER_PLATFORM);
  assert.ok(yt.entries.every((e) => e.unknowns.includes("subscribers")));

  const tt = result.platforms.find((p) => p.platform === "tiktok");
  assert.ok(tt.entries.some((e) => e.name === "#HotWheelsTok"));

  assert.equal(result.sources.reddit.disabled, true, "reddit still stopped without approval");
  assert.equal(result.terms.checkedAt, "2026-12-22");
  assert.match(result.note, /join yourself/i);
});

test("disabled sources are reported with a reason and never fabricate candidates", async () => {
  const result = await runFinder({ type: "book", title: "Dune" }, { now: NOW, env: {}, fetchImpl: makeFetch([]), requestGapMs: 0 });
  assert.equal(result.sources.facebook.disabled, true);
  assert.equal(result.sources.youtube.disabled, true);
  assert.equal(result.sources.reddit.disabled, true);
  const fb = result.platforms.find((p) => p.platform === "facebook");
  assert.ok(fb, "disabled source still appears so the UI can show why");
  assert.equal(fb.entries.length, 0);
});

// ---------------------------------------------------------------------------
// Cache: 7 days per item type; refresh re-searches
// ---------------------------------------------------------------------------

test("finder caches results for 7 days per item type; refresh and expiry re-search", async () => {
  const env = { BRAVE_API_KEY: "b" };
  const route = [[/api\.search\.brave\.com/, { web: { results: [{ title: "Comic Crew | Facebook", url: "https://www.facebook.com/groups/crew", description: "Public Group · 5,000 members" }] } }]];
  let fetchImpl = makeFetch(route);
  let store = { entries: {} };
  const cacheIo = { load: async () => store, save: async (c) => { store = c; } };

  const first = await findCommunities({ type: "comic", title: "Batman" }, { now: NOW, env, fetchImpl, cacheIo, requestGapMs: 0 });
  assert.equal(first.cached, false);
  const firstCalls = fetchImpl.calls.length;
  assert.ok(firstCalls > 0);

  // Within TTL → cache hit, no network.
  const second = await findCommunities({ type: "comic", title: "Batman" }, { now: new Date(NOW.getTime() + 2 * 24 * 3600 * 1000), env, fetchImpl, cacheIo, requestGapMs: 0 });
  assert.equal(second.cached, true);
  assert.ok(second.cachedAt);
  assert.equal(fetchImpl.calls.length, firstCalls, "no new requests inside the 7-day window");

  // Day 8 → expired → re-searches.
  fetchImpl = makeFetch(route);
  const third = await findCommunities({ type: "comic", title: "Batman" }, { now: new Date(NOW.getTime() + 8 * 24 * 3600 * 1000), env, fetchImpl, cacheIo, requestGapMs: 0 });
  assert.equal(third.cached, false);
  assert.ok(fetchImpl.calls.length > 0, "expired cache triggers a real search");

  // Refresh button bypasses the cache even inside the window.
  fetchImpl = makeFetch(route);
  const refreshed = await findCommunities({ type: "comic", title: "Batman" }, { now: NOW, refresh: true, env, fetchImpl, cacheIo, requestGapMs: 0 });
  assert.equal(refreshed.cached, false);
  assert.ok(fetchImpl.calls.length > 0, "refresh re-searches");

  // TTL constant is 7 days.
  assert.equal(TTL_MS, 7 * 24 * 3600 * 1000);
  const cache = writeCache({ entries: {} }, "comic", { x: 1 }, { now: NOW });
  assert.ok(readCache(cache, "comic", { now: NOW }));
  assert.equal(readCache(cache, "comic", { now: new Date(NOW.getTime() + TTL_MS + 1) }), null);
});

// ---------------------------------------------------------------------------
// Query builder + safety
// ---------------------------------------------------------------------------

test("item query uses title/brand/set words and falls back to the type label", () => {
  assert.equal(buildItemQuery({ title: "Charizard", brand: "Pokemon", set: "Base Set" }), "Charizard Pokemon Base Set");
  assert.equal(buildItemQuery({ type: "hot_wheels" }), "Hot Wheels");
  assert.equal(buildItemQuery({}), "Other");
});

test("finder output contains no passwords, no buyer data, and never auto-joins or posts", async () => {
  const result = await runFinder({ type: "comic", title: "Batman" }, { now: NOW, env: { BRAVE_API_KEY: "b" }, fetchImpl: makeFetch([[/./, () => jsonRes({}, 200)]]), requestGapMs: 0 });
  const json = JSON.stringify(result);
  // Env-var NAMES in an explanatory message are fine; credential VALUES are not.
  assert.ok(!/"(client_secret|secret|token|api_key|password|access_token)"\s*:/i.test(json), "no credential fields in output");
  assert.ok(!/Bearer\s+\S/.test(json), "no bearer tokens in output");
  assert.ok(!/auto-?join|auto-?post/i.test(json));
  assert.match(result.note, /never posts automatically|nothing here posts/i);
});

test("runFinder with approved Reddit credentials reads real-shaped data end to end", async () => {
  const env = { REDDIT_CLIENT_ID: "id", REDDIT_CLIENT_SECRET: "sec", REDDIT_DATA_API_APPROVED: "yes" };
  const fetchImpl = makeFetch([
    [/api\/v1\/access_token/, { access_token: "tok", expires_in: 3600 }],
    [/subreddits\/search/, subredditSearchFixture],
    [/about\/rules/, rulesFixture],
    [/\/new/, newFixture(NOW)],
    [/about\.json/, { data: { subscribers: 145000, lang: "en", public_description: "diecast collectors" } }],
  ]);
  const result = await runFinder({ type: "hot_wheels", title: "Red Barbarian" }, { now: NOW, env, fetchImpl, requestGapMs: 0 });
  assert.equal(result.sources.reddit.ok, true);
  assert.equal(result.sources.reddit.detailsRead, 3);
  const reddit = result.platforms.find((p) => p.platform === "reddit");
  assert.ok(reddit && reddit.entries.length > 0);
  const top = reddit.entries[0];
  assert.ok(top.joinUrl.startsWith("https://www.reddit.com/r/"));
  assert.ok(Number.isFinite(top.members));
  assert.ok(top.warmup.length === 4);
  assert.ok(top.evidence.some((e) => e.label === "size" && e.points > 0));
  // Rules read from the API classify the sub as "no selling" → the entry says so.
  const hw = reddit.entries.find((e) => e.name === "r/HotWheels");
  assert.ok(hw);
  assert.equal(hw.rulesSentence.includes("prohibited"), true);
  assert.ok(!JSON.stringify(result.sources.reddit).includes('"token"'), "token never leaks into output");
});

test("parseRules classifies a real HotWheels-style rule set as thread-only or forbidden correctly", () => {
  const thread = redditSource.parseRules({
    data: { rules: [{ short_name: "Trade & Sale", description: "All buying, selling and trading happens in the monthly Trade & Sale thread only." }] },
  });
  assert.equal(thread.classification.postTarget, "thread_only");
  const banned = redditSource.parseRules({ data: { rules: [{ short_name: "No BST", description: "Buy/sell/trade is not permitted." }] } });
  assert.equal(banned.classification.postTarget, "no");
});
