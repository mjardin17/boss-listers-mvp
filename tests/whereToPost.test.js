const test = require("node:test");
const assert = require("node:assert/strict");

const { loadSeed, seedDestinations, sellingScope, tiktokHashtags, PRODUCT_TYPES } = require("../lib/whereToPost/seed");
const { classifyDestination, classifyRulesText, filterForPosting } = require("../lib/whereToPost/rules");
const registry = require("../lib/whereToPost/registry");
const { joinFirstPlan, warmupSteps, needsMembership, isJoinFirstUser } = require("../lib/whereToPost/warmup");
const { badgeFor, rankByResults } = require("../lib/whereToPost/results");
const { recommend, cadenceCheck, staggerPlan, captionVariants, youtubeChannelGroup } = require("../lib/whereToPost/recommender");
const { termsReport, detectSearchProvider } = require("../lib/whereToPost/termsStatus");

const DAYS = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Seed: verified research only, no invented groups, joined defaults false
// ---------------------------------------------------------------------------

test("seed carries only verified research entries; Facebook starts empty", () => {
  const seed = loadSeed();
  const ids = seedDestinations().map((d) => d.id);
  assert.ok(ids.includes("reddit_hotwheels"));
  assert.ok(ids.includes("reddit_comicswap"));
  assert.ok(ids.includes("reddit_actionfigures"));
  assert.ok(ids.includes("reddit_pkmntcgtrades"));
  assert.equal(seed.facebook.destinations.length, 0, "Facebook must start empty — Joshua adds groups he joined");
  // The diecast sales sub was research-unconfirmed; it was confirmed live on
  // 2026-12-23 in r/HotWheels' monthly thread and seeded with unknown rules.
  const dx = seedDestinations().find((d) => d.id === "reddit_diecastexchange");
  assert.ok(dx, "confirmed sub must be seeded");
  assert.equal(dx.allows_selling, "unknown", "its own rules stay unknown until read");
  assert.match(dx.source, /live/i);
  assert.equal(dx.joined, false);
  // Anything else still unconfirmed stays out of the seed.
  assert.ok(!ids.some((id) => /diecast.*sale|sale.*diecast/.test(id)), "no other unconfirmed sales sub may be seeded");
  // No invented sizes anywhere in the seed text.
  assert.ok(!JSON.stringify(seed).match(/"subscribers"\s*:\s*\d/), "seed must not invent subscriber counts");
});

test("every seed destination defaults to joined = false and carries a rules note", () => {
  for (const d of seedDestinations()) {
    assert.equal(d.joined, false, `${d.id} must default to joined=false`);
    assert.ok(d.rules_note && d.rules_note.length > 0, `${d.id} needs its rules recorded`);
    assert.ok(["yes", "no", "unknown"].includes(d.allows_selling), `${d.id} allows_selling must be yes/no/unknown`);
  }
});

test("research-verified selling rules classify exactly as researched", () => {
  const byId = Object.fromEntries(seedDestinations().map((d) => [d.id, d]));
  assert.equal(classifyDestination(byId.reddit_hotwheels).postTarget, "thread_only");
  assert.equal(classifyDestination(byId.reddit_comicswap).postTarget, "yes");
  assert.equal(classifyDestination(byId.reddit_actionfigures).postTarget, "no");
  assert.equal(classifyDestination(byId.reddit_comicbooks).postTarget, "no");
  assert.equal(classifyDestination(byId.reddit_pkmntcgcollections).postTarget, "no");
  assert.equal(classifyDestination(byId.reddit_pkmntcgtrades).postTarget, "unknown");
  assert.equal(sellingScope(byId.reddit_pkmntcgtrades), "unknown");
});

test("TikTok hashtags come from Joshua's named tags and stay labeled unverified", () => {
  assert.deepEqual(tiktokHashtags("pokemon_card"), ["CardTok", "PokeTok"]);
  assert.deepEqual(tiktokHashtags("book"), ["BookTok"]);
  assert.deepEqual(tiktokHashtags("hot_wheels"), ["HotWheelsTok"]);
  assert.equal(loadSeed().tiktokHashtags._label.includes("NOT size-verified"), true);
});

// ---------------------------------------------------------------------------
// Rules first: never recommend what the rules forbid
// ---------------------------------------------------------------------------

test("filterForPosting never returns a forbidden destination as a target", () => {
  const dests = seedDestinations().filter((d) => d.product_types.includes("action_figure") || d.product_types.includes("comic") || d.product_types.length === 0);
  const { targets, blocked } = filterForPosting(dests, { forSale: true });
  const targetIds = targets.map((t) => t.id);
  assert.ok(!targetIds.includes("reddit_actionfigures"), "r/ActionFigures forbids sales");
  assert.ok(!targetIds.includes("reddit_comicbooks"), "r/comicbooks forbids buy/sell/trade");
  assert.ok(blocked.some((b) => b.id === "reddit_actionfigures"));
  assert.ok(targetIds.includes("reddit_comicswap"));
  assert.ok(targetIds.includes("reddit_toyexchange"), "unknown rules stay visible but flagged");
});

test("unknown rules are labeled 'check the group rules first', not assumed safe", () => {
  const { targets } = filterForPosting([{ ...seedDestinations().find((d) => d.id === "reddit_pkmntcgtrades") }], { forSale: true });
  assert.equal(targets[0].classification.postTarget, "unknown");
  assert.equal(targets[0].label, "check the group rules first");
  const cls = classifyRulesText("No rules found.");
  assert.equal(cls.postTarget, "unknown");
});

test("rules text classifier reads real rule shapes", () => {
  assert.equal(classifyRulesText("Sales posts are PROHIBITED here. Take them to /r/toyexchange.").postTarget, "no");
  assert.equal(classifyRulesText("Buy/sell/trade is not permitted on this subreddit.").postTarget, "no");
  assert.equal(classifyRulesText("All selling must happen in the monthly Trade & Sale thread.").postTarget, "thread_only");
  assert.equal(classifyRulesText("Buy, sell or trade freely in the comments; use the Verified flair.").postTarget, "yes");
  assert.equal(classifyRulesText("").postTarget, "unknown");
  // Prohibition beats an allowed-looking phrase elsewhere in the text.
  assert.equal(classifyRulesText("Selling allowed on flair posts, but sales posts are prohibited.").postTarget, "no");
});

// ---------------------------------------------------------------------------
// Registry: add / join / posted / results — pure functions
// ---------------------------------------------------------------------------

test("adding a destination requires name + link, starts joined=false, unknown rules without pasted rules", () => {
  const state = registry.emptyState();
  const bad = registry.applyAdd(state, { name: "Cool group" });
  assert.equal(bad.ok, false);
  const bad2 = registry.applyAdd(state, { name: "Cool group", url: "not-a-url" });
  assert.equal(bad2.ok, false);
  const good = registry.applyAdd(state, { name: "Cool group", url: "https://facebook.com/groups/cool" });
  assert.equal(good.ok, true);
  assert.equal(good.destination.joined, false);
  assert.equal(good.destination.allows_selling, "unknown");
  assert.equal(good.destination.needsJoin, true);
});

test("rules pasted with the destination are stored; join and posted taps are recorded", () => {
  let { state } = registry.applyAdd(registry.emptyState(), {
    name: "Comic Buy Sell Trade",
    url: "https://facebook.com/groups/cbst",
    platform: "facebook",
    product_types: ["comic"],
    rules_note: "For Sale Sunday only.",
    allows_selling: "yes",
  });
  const id = Object.keys(state.destinations)[0];
  const joined = registry.applyJoin(state, id, "2026-12-22T10:00:00.000Z");
  assert.equal(joined.destination.joined, true);
  state = joined.state;
  const posted = registry.applyPosted(state, id, { at: "2026-12-23T10:00:00.000Z", productType: "comic" });
  assert.equal(posted.destination.last_posted_at, "2026-12-23T10:00:00.000Z");
  state = posted.state;
  const result = registry.applyResult(state, id, { product_type: "comic", views: 40, saves: 2, messages: 1, sale: false }, "2026-12-24T10:00:00.000Z");
  assert.equal(result.ok, true);
  assert.equal(result.destination.results.length, 1);
  assert.equal(result.destination.results[0].views, 40);
  // Missing numbers stay null — never guessed to zero.
  const r2 = registry.applyResult(result.state, id, { product_type: "comic" });
  assert.equal(r2.destination.results[1].views, null);
});

test("mergeState overlays user edits on the seed and keeps joined=false default", () => {
  const state = registry.mergeState({
    destinations: { reddit_comicswap: { joined: true, rules_note: "edited by Joshua" }, mine: { id: "mine", name: "My group", url: "https://x.test/g", platform: "facebook" } },
    history: [{ at: "2026-12-22T00:00:00.000Z", type: "joined", destinationId: "reddit_comicswap" }],
  });
  assert.equal(state.destinations.reddit_comicswap.joined, true);
  assert.equal(state.destinations.reddit_comicswap.rules_note, "edited by Joshua");
  assert.equal(state.destinations.reddit_hotwheels.joined, false, "untouched seed rows stay joined=false");
  assert.equal(state.destinations.mine.joined, false);
  assert.equal(state.history.length, 1);
});

// ---------------------------------------------------------------------------
// Join-first + warm-up (correction: he has joined NOTHING)
// ---------------------------------------------------------------------------

test("a fresh registry is a join-first user and gets start-here, not post targets", () => {
  const dests = seedDestinations();
  assert.equal(isJoinFirstUser(dests), true);
  const rec = recommend({ item: { type: "pokemon_card", title: "Pikachu card" }, destinations: dests, now: new Date("2026-12-23T12:00:00.000Z") });
  assert.equal(rec.mode, "join_first");
  assert.ok(rec.startHere.length >= 1 && rec.startHere.length <= 3, "first screen is join these 3");
  assert.ok(rec.startHere.some((s) => s.id === "reddit_pkmntcgtrades"), "card type surfaces the card sub");
  assert.ok(rec.startHere.every((s) => typeof s.why === "string" && s.why.length > 0));
  assert.ok(rec.startHere.every((s) => Array.isArray(s.warmup) && s.warmup.length === 4));
  assert.ok(rec.startHere.every((s) => s.url.startsWith("https://")), "every join target carries a link");
});

test("own accounts work as post targets without any membership", () => {
  const dests = seedDestinations();
  const rec = recommend({ item: { type: "hot_wheels", title: "Red Barb" }, destinations: dests, now: new Date("2026-12-23T12:00:00.000Z") });
  const platforms = rec.platforms.map((p) => p.platform);
  assert.ok(platforms.includes("tiktok"));
  assert.ok(platforms.includes("instagram"));
  assert.ok(platforms.includes("youtube"));
  assert.ok(platforms.includes("pinterest"));
  assert.ok(platforms.includes("whatnot"));
  const tiktok = rec.platforms.find((p) => p.platform === "tiktok");
  assert.ok(tiktok.entries.every((e) => e.needsMembership === false));
  // Joined-community targets are absent until he taps "I joined".
  const reddit = rec.platforms.find((p) => p.platform === "reddit");
  assert.ok(!reddit || reddit.entries.every((e) => e.joined === true));
});

test("warm-up checklist exists per destination with the 4 required steps", () => {
  const dest = seedDestinations().find((d) => d.id === "reddit_comicswap");
  const steps = warmupSteps(dest, { now: new Date("2026-12-23T00:00:00.000Z") });
  assert.equal(steps.length, 4);
  assert.match(steps[0].text, /rules/i);
  assert.match(steps[1].text, /comment helpfully/i);
  assert.match(steps[2].text, /non-promotional collection photo/i);
  assert.match(steps[3].text, /For Sale thread|sale day/i);
  assert.ok(new Date(steps[1].earliestAt) > new Date("2026-12-23T00:00:00.000Z"));
});

test("joinFirstPlan never suggests a group that forbids selling and caps at 3", () => {
  const plan = joinFirstPlan({ productType: "action_figure", destinations: seedDestinations(), finderCandidates: [], limit: 3 });
  assert.ok(plan.length <= 3);
  assert.ok(!plan.some((p) => p.id === "reddit_actionfigures"), "forbidden group is not worth joining for selling");
  assert.ok(plan.some((p) => p.id === "reddit_toyexchange"), "the exchange sub r/ActionFigures points to is worth joining");
});

// ---------------------------------------------------------------------------
// Cadence + anti-spam staggering
// ---------------------------------------------------------------------------

test("cadence: posted 3 days ago says wait until the real date", () => {
  const now = new Date("2026-12-23T12:00:00.000Z");
  const dest = { cadence_days: 5, last_posted_at: "2026-12-20T12:00:00.000Z", cadence_limit: "1 post per 5 days" };
  const c = cadenceCheck(dest, now);
  assert.equal(c.blocked, true);
  assert.match(c.message, /posted 3 days ago, wait until 2026-12-25/);
  const ok = cadenceCheck({ ...dest, last_posted_at: "2026-12-01T12:00:00.000Z" }, now);
  assert.equal(ok.blocked, false);
  const noCadence = cadenceCheck({ cadence_days: null, last_posted_at: null }, now);
  assert.equal(noCadence.blocked, false);
});

test("stagger: never two posts on the same calendar day, caption variants rotate", () => {
  const now = new Date("2026-12-23T09:00:00.000Z");
  const entries = ["a", "b", "c"].map((id) => ({ id, cadence: { blocked: false, waitUntil: null } }));
  const plan = staggerPlan(entries, { now });
  const days = plan.map((p) => p.suggestedAt.slice(0, 10));
  assert.equal(new Set(days).size, 3, "one community post per day");
  const variants = plan.map((p) => p.captionVariant);
  assert.notEqual(variants[0], variants[1]);
  // A destination still inside its cadence wait is scheduled after the wait.
  const waiting = staggerPlan([{ id: "x", cadence: { blocked: true, waitUntil: new Date(now.getTime() + 3 * DAYS).toISOString() } }], { now });
  assert.ok(new Date(waiting[0].suggestedAt) >= new Date(now.getTime() + 3 * DAYS));
});

test("caption variants use the existing caption builder and differ", () => {
  const item = { type: "comic", title: "Amazing Fantasy #15", keywords: ["spider-man", "key issue", "silver age"], price: 1200 };
  const variants = captionVariants(item, "facebook");
  assert.equal(variants.length, 3);
  assert.ok(variants.every((v) => typeof v === "string" && v.includes("Amazing Fantasy")));
  assert.notEqual(variants[0], variants[1], "rotated keywords produce different captions");
});

// ---------------------------------------------------------------------------
// Results: badges from real data only
// ---------------------------------------------------------------------------

test("badges: worked well / did nothing appear only with recorded real results", () => {
  assert.equal(badgeFor([]).badge, null, "no data, no badge");
  assert.equal(badgeFor([{ at: "x", product_type: "book", views: null, saves: null, messages: null, sale: false }]).badge, null, "empty record is not a verdict");
  assert.equal(badgeFor([{ views: 5, saves: 0, messages: 0, sale: false }]).badge, "did_nothing");
  assert.equal(badgeFor([{ views: 0, saves: 0, messages: 0, sale: false }]).badge, "did_nothing");
  assert.equal(badgeFor([{ views: 400, saves: 3, messages: 0, sale: false }]).badge, "worked_well");
  assert.equal(badgeFor([{ views: 0, saves: 0, messages: 2, sale: false }]).badge, "worked_well");
  assert.equal(badgeFor([{ views: 0, saves: 0, messages: 0, sale: true }]).badge, "worked_well");
  // Product-type scoping: results for another type do not badge this one.
  assert.equal(badgeFor([{ product_type: "comic", views: 900, saves: 9, messages: 3, sale: true }], { productType: "book" }).badge, null);
});

test("rankByResults puts destinations that actually worked first — real data only", () => {
  const dests = [
    { id: "no_data", results: [] },
    { id: "worked", results: [{ product_type: "book", views: 900, saves: 4, messages: 1, sale: false }] },
    { id: "nothing", results: [{ product_type: "book", views: 0, saves: 0, messages: 0, sale: false }] },
  ];
  const ranked = rankByResults(dests, { productType: "book" });
  assert.deepEqual(ranked.map((r) => r.destination.id), ["worked", "no_data", "nothing"]);
});

// ---------------------------------------------------------------------------
// Recommender output safety + ideas
// ---------------------------------------------------------------------------

test("recommender output never claims to post by itself and carries checklists", () => {
  const rec = recommend({ item: { type: "book", title: "Dune hardcover" }, destinations: seedDestinations(), now: new Date() });
  assert.equal(rec.nothingAutoPosts, true);
  for (const p of rec.platforms) {
    for (const e of p.entries) {
      assert.ok(e.checklist && typeof e.checklist.caption === "string" && e.checklist.caption.length > 0);
      assert.ok(e.checklist.openUrl.startsWith("https://"));
      assert.match(e.checklist.confirm, /I posted it/);
      assert.ok(e.suggestedAt, "every target has a staggered slot");
      assert.ok(!/\bauto-?post\b/i.test(e.checklist.confirm), "checklist never offers auto-posting");
    }
  }
});

test("rules-forbidden destinations appear only as blocked explanations", () => {
  const rec = recommend({ item: { type: "comic", title: "Batman #1" }, destinations: seedDestinations(), now: new Date() });
  const allTargets = rec.platforms.flatMap((p) => p.entries.map((e) => e.id));
  assert.ok(!allTargets.includes("reddit_comicbooks"));
  assert.ok(rec.blockedTargets.some((b) => b.id === "reddit_comicbooks"));
  assert.ok(rec.blockedTargets.every((b) => /forbid/i.test(b.reason)));
});

test("YouTube group mapping follows JOB-CHANNEL-VIDEOS: Cards / Diecast / Main", () => {
  assert.equal(youtubeChannelGroup("pokemon_card"), "Cards");
  assert.equal(youtubeChannelGroup("sports_card"), "Cards");
  assert.equal(youtubeChannelGroup("hot_wheels"), "Diecast");
  assert.equal(youtubeChannelGroup("book"), "Main");
  assert.equal(youtubeChannelGroup("comic"), "Main");
});

test("TikTok ideas carry verified disclosure rules and never 'link in bio to buy'", () => {
  const rec = recommend({ item: { type: "pokemon_card" }, destinations: seedDestinations(), now: new Date() });
  const t = rec.ideas.tiktok;
  assert.ok(t.hashtags.includes("#CardTok"));
  assert.match(t.disclosure, /Promotional content/);
  assert.match(t.disclosure, /never write 'link in bio to buy'/i, "TikTok Shop rule must be stated as a prohibition");
  assert.ok(Array.isArray(t.windows) && t.windows.length >= 1);
  const entry = rec.platforms.find((p) => p.platform === "tiktok").entries[0];
  assert.ok(!/link in bio to buy/i.test(entry.checklist.caption), "captions must never say 'link in bio to buy'");
});

test("product type vocabulary matches the job's seven types", () => {
  assert.deepEqual(PRODUCT_TYPES.map((p) => p.id), ["pokemon_card", "sports_card", "hot_wheels", "action_figure", "comic", "book", "other"]);
});

// ---------------------------------------------------------------------------
// Terms status: Reddit stopped, YouTube allowed, web search key-needed
// ---------------------------------------------------------------------------

test("terms report stops Reddit without approval and names the search provider in use", () => {
  const off = termsReport({});
  const reddit = off.sources.find((s) => s.id === "reddit");
  assert.equal(reddit.allowed, false);
  assert.match(reddit.reason, /separate agreement|license/i);
  const yt = off.sources.find((s) => s.id === "youtube");
  assert.equal(yt.allowed, false); // no key in this env
  assert.equal(detectSearchProvider({}), null);
  assert.equal(detectSearchProvider({ BRAVE_API_KEY: "x" }), "brave");
  assert.equal(detectSearchProvider({ TAVILY_API_KEY: "x" }), "tavily");

  const on = termsReport({ REDDIT_CLIENT_ID: "a", REDDIT_CLIENT_SECRET: "b", REDDIT_DATA_API_APPROVED: "yes", YOUTUBE_API_KEY: "k", BRAVE_API_KEY: "brv" });
  assert.equal(on.sources.find((s) => s.id === "reddit").allowed, true, "acknowledged approval enables it");
  assert.equal(on.provider, "brave");
  assert.equal(on.sources.find((s) => s.id === "youtube").allowed, true);
  const fb = on.sources.find((s) => s.id === "facebook");
  assert.equal(fb.allowed, true);
  assert.match(fb.reason, /never logs in/i);
});

test("Buddy hands 'where should I post' questions to the Where-to-post tab — never publish commands", () => {
  const { routeIntent } = require("../lib/buddy/intentRouter");
  assert.equal(routeIntent("where should I post this pokemon card").path, "/social?tab=where-to-post");
  assert.equal(routeIntent("where can i post my hot wheels commercial").id, "where_to_post");
  assert.equal(routeIntent("which groups should i post comics in").id, "where_to_post");
  // Publish commands stay with the proposal tools, untouched.
  assert.equal(routeIntent("post this on eBay"), null);
  assert.equal(routeIntent("publish my draft"), null);
  // Existing handoffs still work.
  assert.equal(routeIntent("show me all storefronts").path, "/storefronts");
});

test("needsMembership: own accounts are not communities; registry communities are", () => {
  const byId = Object.fromEntries(seedDestinations().map((d) => [d.id, d]));
  assert.equal(needsMembership(byId.own_tiktok), false);
  assert.equal(needsMembership(byId.own_whatnot_show_chat), false);
  assert.equal(needsMembership(byId.reddit_comicswap), true);
});
