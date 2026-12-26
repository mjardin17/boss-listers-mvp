// Post checker: classifiers, per-store read checks, the eight-store report, the
// one-tap retry rules, the scheduled check (never posts), and the migration and
// route wiring. Runs on fakes only: no network, no database, no real store.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.SUPABASE_URL = process.env.SUPABASE_URL || "https://example.invalid";
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "test-service-role-placeholder";

const checks = require("../lib/postChecker/checks");
const service = require("../lib/postChecker/service");
const { TrialExhaustedError } = require("../lib/trial/trialGate");

const ROOT = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const { STATES, VIDEO_STATES } = checks;
const TENANT = "tenant-under-test";
const SESSION = { tenantId: TENANT, userId: "user-under-test" };

function res(status, body, text) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => (text !== undefined ? text : JSON.stringify(body || {})),
  };
}

/** A fetch that answers by URL substring; records every call. */
function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, opts = {}) => {
    calls.push({ url: String(url), headers: opts.headers || {} });
    for (const [needle, answer] of routes) {
      if (String(url).includes(needle)) {
        if (answer instanceof Error) throw answer;
        return answer;
      }
    }
    return res(404, {}, "not found");
  };
  fn.calls = calls;
  return fn;
}

const ENV = { ETSY_KEYSTRING: "keystring-fake", ETSY_SHARED_SECRET: "secret-fake", FB_ACCESS_TOKEN: "fb-fake", IG_ACCESS_TOKEN: "ig-fake" };
const token = async (platform) => `${platform}-token-fake`;

function ctxWith(routes, env = ENV) {
  const f = fakeFetch(routes);
  return { ctx: { tenantId: TENANT, fetch: f, token, env }, calls: f.calls };
}

// ---------------------------------------------------------------------------
// Classifiers
// ---------------------------------------------------------------------------

test("eBay offers: published is landed, unpublished is draft, none is missing", () => {
  assert.equal(checks.classifyEbayOffers({ offers: [{ status: "PUBLISHED", listing: { listingId: "110" } }] }).state, STATES.LANDED);
  assert.equal(checks.classifyEbayOffers({ offers: [{ status: "UNPUBLISHED" }] }).state, STATES.DRAFT);
  assert.equal(checks.classifyEbayOffers({ offers: [] }).state, STATES.MISSING);
  assert.equal(checks.classifyEbayOffers({ offers: [{ status: "ENDED" }] }).state, STATES.MISSING);
});

test("Etsy: active and sold out are landed; draft is draft; removed is missing; no state is unverified", () => {
  assert.equal(checks.classifyEtsyListing({ state: "active" }).state, STATES.LANDED);
  assert.equal(checks.classifyEtsyListing({ state: "sold_out" }).state, STATES.LANDED);
  assert.equal(checks.classifyEtsyListing({ state: "draft" }).state, STATES.DRAFT);
  assert.equal(checks.classifyEtsyListing({ state: "removed" }).state, STATES.MISSING);
  assert.equal(checks.classifyEtsyListing({}).state, STATES.UNVERIFIED);
});

test("Facebook catalog item: published is landed, staging is draft, rejected is failed", () => {
  assert.equal(checks.classifyFacebookItem({ id: "1", visibility: "published" }).state, STATES.LANDED);
  assert.equal(checks.classifyFacebookItem({ id: "1", visibility: "staging" }).state, STATES.DRAFT);
  assert.equal(checks.classifyFacebookItem({ id: "1", visibility: "published", review_status: "rejected" }).state, STATES.FAILED);
  assert.equal(checks.classifyFacebookItem({ id: "1" }).state, STATES.UNVERIFIED);
});

test("Instagram media: a found post is landed and keeps its media type", () => {
  const v = checks.classifyInstagramMedia({ id: "9", media_type: "VIDEO" });
  assert.equal(v.state, STATES.LANDED);
  assert.equal(v.mediaType, "VIDEO");
  assert.equal(checks.classifyInstagramMedia({}).state, STATES.UNVERIFIED);
});

test("video verdicts: none sent, attached/not attached where the store exposes media, otherwise not verifiable", () => {
  assert.equal(checks.videoVerdict("etsy", null), VIDEO_STATES.NONE_SENT);
  assert.equal(checks.videoVerdict("instagram", "https://v.example/x.mp4", { mediaType: "VIDEO" }), VIDEO_STATES.ATTACHED);
  assert.equal(checks.videoVerdict("instagram", "https://v.example/x.mp4", { mediaType: "IMAGE" }), VIDEO_STATES.NOT_ATTACHED);
  assert.equal(checks.videoVerdict("etsy", "https://v.example/x.mp4", { videoCount: 0 }), VIDEO_STATES.NOT_ATTACHED);
  assert.equal(checks.videoVerdict("etsy", "https://v.example/x.mp4", { videoCount: 1 }), VIDEO_STATES.ATTACHED);
  assert.equal(checks.videoVerdict("ebay", "https://v.example/x.mp4"), VIDEO_STATES.NOT_VERIFIABLE);
});

test("expected video follows the poster: per-store commercial first, then the shared video", () => {
  const media = { videoUrl: "https://v.example/shared.mp4", commercialTikTokUrl: "https://v.example/tt.mp4", commercialFacebookUrl: null, commercialInstagramUrl: "https://v.example/ig.mp4" };
  assert.equal(checks.expectedVideoFor("tiktok", media), "https://v.example/tt.mp4");
  assert.equal(checks.expectedVideoFor("facebook", media), "https://v.example/shared.mp4");
  assert.equal(checks.expectedVideoFor("instagram", media), "https://v.example/ig.mp4");
  assert.equal(checks.expectedVideoFor("etsy", media), "https://v.example/shared.mp4");
  assert.equal(checks.expectedVideoFor("etsy", { videoUrl: null }), null);
});

// ---------------------------------------------------------------------------
// Per-store read checks (fake fetch, no network)
// ---------------------------------------------------------------------------

test("eBay check reads the offer by SKU with the tenant's token and reports landed", async () => {
  const { ctx, calls } = ctxWith([["/sell/inventory/v1/offer", res(200, { offers: [{ status: "PUBLISHED", listing: { listingId: "555" } }] })]]);
  const out = await checks.checkRecord({ marketplace: "ebay", sku: "SKU-1", listing_id: "555", video_url: null }, ctx);
  assert.equal(out.state, STATES.LANDED);
  assert.match(calls[0].url, /sku=SKU-1/);
  assert.equal(calls[0].headers.Authorization, "Bearer ebay-token-fake");
  assert.doesNotMatch(calls[0].url, /token/);
});

test("Etsy check: 404 is missing; active with a video attached is landed and attached", async () => {
  const gone = await checks.checkRecord({ marketplace: "etsy", listing_id: "1", video_url: null }, ctxWith([["/listings/1", res(404, {})]]).ctx);
  assert.equal(gone.state, STATES.MISSING);

  const live = ctxWith([
    ["/listings/2/videos", res(200, { count: 1, results: [{}] })],
    ["/listings/2", res(200, { state: "active" })],
  ]);
  const out = await checks.checkRecord({ marketplace: "etsy", listing_id: "2", video_url: "https://v.example/a.mp4" }, live.ctx);
  assert.equal(out.state, STATES.LANDED);
  assert.equal(out.videoState, VIDEO_STATES.ATTACHED);
  assert.equal(live.calls[0].headers["x-api-key"], "keystring-fake:secret-fake");
});

test("Instagram check: a video post is landed and attached; a missing post is missing", async () => {
  const video = ctxWith([["graph.instagram.com", res(200, { id: "9", media_type: "VIDEO", permalink: "https://www.instagram.com/p/9/" })]]);
  const out = await checks.checkRecord({ marketplace: "instagram", listing_id: "9", video_url: "https://v.example/ig.mp4" }, video.ctx);
  assert.equal(out.state, STATES.LANDED);
  assert.equal(out.videoState, VIDEO_STATES.ATTACHED);

  const gone = ctxWith([["graph.instagram.com", res(400, {}, '{"error":{"message":"Object with ID does not exist"}}')]]);
  const out2 = await checks.checkRecord({ marketplace: "instagram", listing_id: "9", video_url: null }, gone.ctx);
  assert.equal(out2.state, STATES.MISSING);
});

test("Pinterest check reads the saved Pin by ID from the selected API environment", async () => {
  const live = ctxWith([["api-sandbox.pinterest.com/v5/pins/pin-123", res(200, { id: "pin-123", board_id: "board-7", link: "https://shop.example/item", title: "Real product" })]]);
  const out = await checks.checkRecord({ marketplace: "pinterest", listing_id: "pin-123", video_url: null }, { ...live.ctx, env: { ...ENV, PINTEREST_API_ENV: "trial" } });
  assert.equal(out.state, STATES.LANDED);
  assert.equal(out.url, "https://www.pinterest.com/pin/pin-123/");
  assert.equal(out.boardId, "board-7");
  assert.equal(out.storeLink, "https://shop.example/item");
  assert.equal(live.calls[0].headers.Authorization, "Bearer pinterest-token-fake");

  const missing = ctxWith([["api-sandbox.pinterest.com/v5/pins/gone", res(404, {})]]);
  assert.equal((await checks.checkRecord({ marketplace: "pinterest", listing_id: "gone" }, { ...missing.ctx, env: { ...ENV, PINTEREST_API_ENV: "trial" } })).state, STATES.MISSING);
});

test("Facebook check: a rejected item is failed; a missing item is missing", async () => {
  const rejected = ctxWith([["graph.facebook.com", res(200, { id: "3", visibility: "published", review_status: "rejected" })]]);
  assert.equal((await checks.checkRecord({ marketplace: "facebook", listing_id: "3" }, rejected.ctx)).state, STATES.FAILED);
  const gone = ctxWith([["graph.facebook.com", res(404, {})]]);
  assert.equal((await checks.checkRecord({ marketplace: "facebook", listing_id: "3" }, gone.ctx)).state, STATES.MISSING);
});

test("a store error or network failure is unverified, never assumed live", async () => {
  const boom = ctxWith([["/sell/inventory/v1/offer", res(500, {})]]);
  const out = await checks.checkRecord({ marketplace: "ebay", sku: "S" }, boom.ctx);
  assert.equal(out.state, STATES.UNVERIFIED);
  assert.match(out.detail, /HTTP 500/);

  const down = ctxWith([["/sell/inventory/v1/offer", new Error("socket hang up with secret-fake-token")]]);
  const out2 = await checks.checkRecord({ marketplace: "ebay", sku: "S" }, down.ctx);
  assert.equal(out2.state, STATES.UNVERIFIED);
  assert.doesNotMatch(out2.detail, /secret-fake-token/, "raw error text must not leak into the report");
});

test("missing keys make the check unverified, not a crash", async () => {
  const { ctx } = ctxWith([], {});
  const out = await checks.checkRecord({ marketplace: "instagram", listing_id: "9" }, ctx);
  assert.equal(out.state, STATES.UNVERIFIED);
  assert.match(out.detail, /not configured/);
});

test("Amazon, TikTok Shop and Bonanza are checkable: with nothing saved they say so and make no network call", async () => {
  assert.equal(checks.STORES.filter((s) => s.checkable).length, 8);
  // Amazon: no seller ID on the connection
  {
    const { ctx, calls } = ctxWith([]);
    ctx.connection = async () => null;
    const out = await checks.checkRecord({ marketplace: "amazon", sku: "S1", listing_id: "x" }, ctx);
    assert.equal(out.state, STATES.UNVERIFIED);
    assert.match(out.detail, /seller ID/);
    assert.equal(calls.length, 0);
  }
  // TikTok Shop: no shop cipher on the connection
  {
    const { ctx, calls } = ctxWith([]);
    ctx.connection = async () => ({});
    const out = await checks.checkRecord({ marketplace: "tiktok", listing_id: "x" }, ctx);
    assert.equal(out.state, STATES.UNVERIFIED);
    assert.match(out.detail, /shop details/);
    assert.equal(calls.length, 0);
  }
  // Bonanza: no dev ID on this server
  {
    const { ctx, calls } = ctxWith([], {});
    const out = await checks.checkRecord({ marketplace: "bonanza", listing_id: "x" }, ctx);
    assert.equal(out.state, STATES.UNVERIFIED);
    assert.match(out.detail, /not configured/);
    assert.equal(calls.length, 0);
  }
});

// ---------------------------------------------------------------------------
// Eight-store report
// ---------------------------------------------------------------------------

test("report always has eight store rows and the Facebook Marketplace note", () => {
  assert.equal(checks.STORES.length, 8);
  const report = service.buildSkuReport("SKU-9", "Test item", [], new Map());
  assert.equal(report.stores.length, 8);
  assert.ok(report.stores.every((r) => r.state === STATES.NOT_SENT));
  assert.equal(report.facebookMarketplace.state, STATES.NOT_CHECKABLE);
  assert.match(report.facebookMarketplace.detail, /no API/);
});

test("report rows: a dropped checkable store can be retried; a not-checkable one cannot", () => {
  const records = [
    { id: "r1", marketplace: "etsy", listing_url: "https://www.etsy.com/listing/1", posted_at: "2026-12-20T08:00:00.000Z" },
    { id: "r2", marketplace: "amazon" },
  ];
  const verdicts = new Map([
    ["r1", { state: STATES.MISSING, detail: "gone", videoState: VIDEO_STATES.NOT_VERIFIABLE }],
    ["r2", { state: STATES.NOT_CHECKABLE, detail: "no read", videoState: VIDEO_STATES.NOT_VERIFIABLE }],
  ]);
  const report = service.buildSkuReport("SKU-9", "Test item", records, verdicts);
  const etsy = report.stores.find((r) => r.store === "etsy");
  const amazon = report.stores.find((r) => r.store === "amazon");
  const ebay = report.stores.find((r) => r.store === "ebay");
  assert.equal(etsy.state, STATES.MISSING);
  assert.equal(etsy.postedAt, "2026-12-20T08:00:00.000Z");
  assert.equal(etsy.proofUrl, "https://www.etsy.com/listing/1");
  assert.equal(etsy.canRetry, true);
  assert.equal(amazon.canRetry, false);
  assert.equal(ebay.state, STATES.NOT_SENT);
});

// ---------------------------------------------------------------------------
// One-tap retry rules
// ---------------------------------------------------------------------------

const GOOD_PRODUCT = { sku: "SKU-1", title: "Vintage lamp", description: "Works", price: 42, quantity: 1, condition: "used", image_url: "https://img.example/a.jpg" };

function retryDeps({ records, fetchRoutes, product = GOOD_PRODUCT, postResult, env = ENV, exhausted = false, assertListable } = {}) {
  const f = fakeFetch(fetchRoutes || []);
  const calls = { post: [], outcome: [], trialRecord: 0, trialAssert: 0, saves: [] };
  const deps = {
    listRecords: async () => records,
    saveCheck: async (a) => calls.saves.push(a),
    connection: async () => null,
    getProduct: async () => product,
    recordOutcome: async (a) => {
      calls.outcome.push(a);
      return { id: "rec-new" };
    },
    poster: {
      postToAllPlatforms: async (tenantId, p, platforms) => {
        calls.post.push({ tenantId, sku: p.sku, platforms });
        return { [platforms[0]]: postResult };
      },
      collectMedia: () => ({ videoUrl: "https://v.example/shared.mp4", commercialFacebookUrl: null }),
    },
    fetch: f,
    token,
    env,
    assertListable: assertListable || (() => {}),
    trial: {
      assertAvailable: async () => {
        calls.trialAssert += 1;
        if (exhausted) throw new TrialExhaustedError({ exhausted: true, limit: 10, used: 10 });
      },
      record: async () => {
        calls.trialRecord += 1;
        return { metered: true, used: 1, limit: 10 };
      },
    },
  };
  return { deps, calls };
}

const ETSY_MISSING_RECORD = { id: "rec-etsy", sku: "SKU-1", marketplace: "etsy", listing_id: "77", status: "posted", video_url: null };

test("retry without the owner's OK posts nothing", async () => {
  const { deps, calls } = retryDeps({ records: [ETSY_MISSING_RECORD] });
  await assert.rejects(service.retryStore({ session: SESSION, sku: "SKU-1", storeId: "etsy", confirm: "yes" }, deps), (e) => e.statusCode === 400);
  await assert.rejects(service.retryStore({ session: SESSION, sku: "SKU-1", storeId: "etsy" }, deps), (e) => e.statusCode === 400);
  assert.equal(calls.post.length, 0);
});

test("retry refuses when nothing was recorded for that store", async () => {
  const { deps, calls } = retryDeps({ records: [] });
  await assert.rejects(service.retryStore({ session: SESSION, sku: "SKU-1", storeId: "etsy", confirm: service.LIVE_CONFIRM }, deps), (e) => e.statusCode === 409);
  assert.equal(calls.post.length, 0);
});

test("retry refuses a listing that is already live or in draft (no duplicate)", async () => {
  const live = retryDeps({ records: [ETSY_MISSING_RECORD], fetchRoutes: [["/listings/77/videos", res(200, { count: 0 })], ["/listings/77", res(200, { state: "active" })]] });
  await assert.rejects(service.retryStore({ session: SESSION, sku: "SKU-1", storeId: "etsy", confirm: service.LIVE_CONFIRM }, live.deps), (e) => e.statusCode === 409);
  assert.equal(live.calls.post.length, 0);

  const draft = retryDeps({ records: [ETSY_MISSING_RECORD], fetchRoutes: [["/listings/77", res(200, { state: "draft" })]] });
  await assert.rejects(service.retryStore({ session: SESSION, sku: "SKU-1", storeId: "etsy", confirm: service.LIVE_CONFIRM }, draft.deps), (e) => e.statusCode === 409);
  assert.equal(draft.calls.post.length, 0);
});

test("retry refuses when the check cannot confirm the store is missing or failed", async () => {
  const { deps, calls } = retryDeps({ records: [ETSY_MISSING_RECORD], fetchRoutes: [["/listings/77", res(500, {})]] });
  await assert.rejects(service.retryStore({ session: SESSION, sku: "SKU-1", storeId: "etsy", confirm: service.LIVE_CONFIRM }, deps), (e) => e.statusCode === 409);
  assert.equal(calls.post.length, 0);
});

test("retry of a dropped Etsy listing reposts once, records it, charges one publish, and re-checks", async () => {
  const { deps, calls } = retryDeps({
    records: [ETSY_MISSING_RECORD],
    fetchRoutes: [["/listings/77", res(404, {})]],
    postResult: { success: true, listingId: "88", url: "https://www.etsy.com/listing/88" },
  });
  // After the repost the fresh record is checked again; make that one active.
  const f = deps.fetch;
  const base = f;
  let posted = false;
  deps.fetch = async (url, opts) => {
    if (posted && String(url).includes("/listings/88")) return res(200, { state: "active" });
    if (posted && String(url).includes("/videos")) return res(200, { count: 0 });
    return base(url, opts);
  };
  const origPost = deps.poster.postToAllPlatforms;
  deps.poster.postToAllPlatforms = async (...args) => {
    posted = true;
    return origPost(...args);
  };
  const row = await service.retryStore({ session: SESSION, sku: "SKU-1", storeId: "etsy", confirm: service.LIVE_CONFIRM }, deps);
  assert.equal(calls.post.length, 1);
  assert.deepEqual(calls.post[0].platforms, ["etsy"]);
  assert.equal(calls.outcome.length, 1);
  assert.equal(calls.outcome[0].result.success, true);
  assert.equal(calls.trialRecord, 1);
  assert.equal(row.reposted, true);
  assert.equal(row.state, STATES.LANDED);
});

test("retry with a failed store post records the error and charges nothing", async () => {
  const { deps, calls } = retryDeps({
    records: [ETSY_MISSING_RECORD],
    fetchRoutes: [["/listings/77", res(404, {})]],
    postResult: { success: false, error: "Etsy rejected the listing" },
  });
  const row = await service.retryStore({ session: SESSION, sku: "SKU-1", storeId: "etsy", confirm: service.LIVE_CONFIRM }, deps);
  assert.equal(row.reposted, false);
  assert.equal(row.state, STATES.FAILED);
  assert.equal(calls.outcome[0].result.success, false);
  assert.equal(calls.trialRecord, 0);
});

test("retry for a Charizard item is blocked before any post", async () => {
  const blocked = { ...GOOD_PRODUCT, title: "Charizard Base Set 2 4/130 holo" };
  const { deps, calls } = retryDeps({
    records: [ETSY_MISSING_RECORD],
    fetchRoutes: [["/listings/77", res(404, {})]],
    product: blocked,
    assertListable: (item) => {
      const err = new Error("This item can't be listed or posted from Boss Listers.");
      err.statusCode = 403;
      throw err;
    },
  });
  await assert.rejects(service.retryStore({ session: SESSION, sku: "SKU-1", storeId: "etsy", confirm: service.LIVE_CONFIRM }, deps), (e) => e.statusCode === 403);
  assert.equal(calls.post.length, 0);
});

test("retry needs a price above zero", async () => {
  const { deps, calls } = retryDeps({ records: [ETSY_MISSING_RECORD], fetchRoutes: [["/listings/77", res(404, {})]], product: { ...GOOD_PRODUCT, price: 0 } });
  await assert.rejects(service.retryStore({ session: SESSION, sku: "SKU-1", storeId: "etsy", confirm: service.LIVE_CONFIRM }, deps), (e) => e.statusCode === 400);
  assert.equal(calls.post.length, 0);
});

test("an exhausted metered trial stops a retry before the post", async () => {
  const { deps, calls } = retryDeps({ records: [ETSY_MISSING_RECORD], fetchRoutes: [["/listings/77", res(404, {})]], exhausted: true });
  await assert.rejects(service.retryStore({ session: SESSION, sku: "SKU-1", storeId: "etsy", confirm: service.LIVE_CONFIRM }, deps), (e) => e instanceof TrialExhaustedError);
  assert.equal(calls.trialAssert, 1);
  assert.equal(calls.post.length, 0);
});

test("a store retry (Amazon) needs a recorded failed post first, and a live post is refused", async () => {
  const amazonFailed = { id: "rec-am", sku: "SKU-1", marketplace: "amazon", listing_id: null, status: "error", video_url: null };
  const ok = retryDeps({ records: [amazonFailed], postResult: { success: true, listingId: "AM-1" } });
  // A repost needs Amazon to confirm the listing is gone: the check reads it with the saved seller ID, and Amazon answers 404.
  ok.deps.connection = async () => ({ sellerId: "A1SELLERTEST" });
  ok.deps.token = token;
  ok.deps.poster.postToAllPlatforms = async (t, p, platforms) => ({ [platforms[0]]: { success: true, listingId: "AM-1" } });
  const row = await service.retryStore({ session: SESSION, sku: "SKU-1", storeId: "amazon", confirm: service.LIVE_CONFIRM }, ok.deps);
  assert.equal(ok.calls.trialRecord, 1);
  assert.equal(row.store, "amazon");

  const amazonLive = { ...amazonFailed, status: "posted" };
  const refused = retryDeps({ records: [amazonLive] });
  await assert.rejects(service.retryStore({ session: SESSION, sku: "SKU-1", storeId: "amazon", confirm: service.LIVE_CONFIRM }, refused.deps), (e) => e.statusCode === 409);
  assert.equal(refused.calls.post.length, 0);
});

// ---------------------------------------------------------------------------
// Scheduled check: reads only, never posts, counts only
// ---------------------------------------------------------------------------

test("runPostCheck saves a check for every record and never posts", async () => {
  const { deps, calls } = retryDeps({
    records: [
      { ...ETSY_MISSING_RECORD, title: "Vintage lamp" },
      { id: "rec-ig", sku: "SKU-2", marketplace: "instagram", listing_id: "9", status: "posted", video_url: null, title: "Chair" },
    ],
    fetchRoutes: [["/listings/77", res(404, {})], ["graph.instagram.com", res(200, { id: "9", media_type: "IMAGE" })]],
  });
  const report = await service.runPostCheck({ tenantId: TENANT }, deps);
  assert.equal(calls.saves.length, 2);
  assert.equal(calls.post.length, 0);
  assert.equal(report.items.length, 2);
});

test("scheduled checks report counts only and never post", async () => {
  const { deps, calls } = retryDeps({
    records: [{ ...ETSY_MISSING_RECORD, title: "Lamp" }],
    fetchRoutes: [["/listings/77", res(404, {})]],
  });
  const summary = await service.runScheduledChecks({ tenantIds: ["tenant-a", "tenant-b"] }, deps);
  assert.equal(summary.tenants, 2);
  assert.equal(calls.post.length, 0);
  assert.equal(calls.trialRecord, 0);
  const text = JSON.stringify(summary);
  assert.doesNotMatch(text, /tenant-a|tenant-b|Lamp|SKU-1/);
});

// ---------------------------------------------------------------------------
// Wiring, migration and hygiene (source checks)
// ---------------------------------------------------------------------------

test("post-everything records live outcomes only, and tolerates a recording failure", () => {
  // The posting logic now lives in the shared core (lib/postEverything.js); the route is a thin wrapper.
  const src = read("lib/postEverything.js");
  assert.match(src, /if \(live\) \{[\s\S]*recordPostOutcome\(/);
  assert.match(src, /recorded = false;/);
  assert.match(src, /recorded,\r?\n/, "response carries the recorded flag");
});

test("the post-check routes: run and retry use a session; the cron route checks the secret and never posts", () => {
  const run = read("pages/api/post-check/run.js");
  const retry = read("pages/api/post-check/retry.js");
  const cron = read("pages/api/cron/post-check.js");
  assert.match(run, /requireSession\(req, res\)/);
  assert.match(retry, /requireSession\(req, res\)/);
  assert.match(retry, /TrialExhaustedError/);
  assert.match(cron, /POST_CHECK_CRON_SECRET/);
  assert.match(cron, /isValidCronSecret/);
  assert.match(cron, /runScheduledChecks/);
  assert.doesNotMatch(cron, /postToAllPlatforms|retryStore/, "the scheduled route must never post");
});

test("the migration adds check columns, schedules hourly with Vault names only, and holds no secrets", () => {
  const sql = read("supabase/migrations/202612190001_post_checks.sql");
  assert.match(sql, /check_state/);
  assert.match(sql, /video_state/);
  assert.match(sql, /'0 \* \* \* \*'/);
  assert.match(sql, /post_check_url/);
  assert.match(sql, /post_check_cron_secret/);
  assert.doesNotMatch(sql, /eyJ|sk_live|https?:\/\/|@/);
});

test("the cron route is on the auth allowlist with a reason", () => {
  const auth = read("scripts/test-api-auth.js");
  assert.match(auth, /cron\/post-check\.js/);
});

test("new post checker files carry no emails, keys or hard-coded project URLs", () => {
  const files = [
    "lib/postChecker/checks.js",
    "lib/postChecker/service.js",
    "lib/postChecker/wiring.js",
    "pages/api/post-check/run.js",
    "pages/api/post-check/retry.js",
    "pages/api/cron/post-check.js",
  ];
  for (const f of files) {
    const src = read(f);
    assert.doesNotMatch(src, /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}/, `${f} has an email`);
    assert.doesNotMatch(src, /eyJ[A-Za-z0-9]{8,}|sk_live|sk-[A-Za-z0-9]{16,}/, `${f} has a key-shaped string`);
  }
});
