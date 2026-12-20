"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const {
  catalog,
  rank,
  arm,
  creative,
  organic,
  totals,
  stopReason,
  platforms,
  day,
} = require("../lib/ads/brain");
const { compile, execute } = require("../lib/ads/platforms");
const { eventRow, fromOrder, checkout, verify, seeds, relay } = require("../lib/ads/tracking");
const { summary } = require("../lib/ads/service");
const { research, hook } = require("../lib/ads/research");
const product = {
  sku: "CARD",
  title: "Collector card",
  price: 20,
  cost: 6,
  quantity: 3,
  status: "active",
  published: true,
  image_url: "https://image.test/a",
  image_urls: ["https://image.test/b"],
};
const [item] = catalog([product], [], 0.1);
const order = {
  order_status: "paid",
  marketplace_order_id: "42",
  order_items: [{ sku: "CARD", quantity: 3, subtotal: 51 }],
  sold_at: "2025-12-12T10:30Z",
  utm_source: "instagram",
};
const choice = { platform: "meta", item, budget: 15, target: 5, reason: "fixture" };
const plan = creative(choice),
  c = { id: "one", day: day(), status: "pending", plan };
const env = {
  GOOGLE_ADS_DEVELOPER_TOKEN: "private",
  PINTEREST_ACCESS_TOKEN: "private",
  FB_PAGE_ID: "page",
  PINTEREST_BOARD_ID: "board",
  TIKTOK_ADS_IDENTITY: "identity",
  TIKTOK_ADS_VIDEOS: '{"CARD":"video"}',
  GOOGLE_ADS_TIMEZONE: "UTC",
  TIKTOK_ADS_TIMEZONE: "UTC",
  ADS_AUDIENCES: JSON.stringify(
    Object.fromEntries(platforms.map((p) => [p, { lookalike: "seed", viewers: "view", recent: "recent" }])),
  ),
};
for (const platform of platforms) {
  env[platform.toUpperCase() + "_ADS_ACCOUNT"] = "123";
  env[platform.toUpperCase() + "_ADS_TOKEN"] = "private";
}

test("catalog uses net margin, excludes drafts, retains unknown costs without funding them", () => {
  assert.equal(item.margin, 12);
  const items = catalog(
    [product, { ...product, status: "draft" }, { ...product, cost: null, sku: "BOOK-X" }],
    ["digital", "copy"].map((kind) => ({ ...product, sku: kind, kind, fees: 1, url: "https://offer.test" })),
    0.1,
  );
  assert.deepEqual(
    items.map((i) => i.kind),
    ["outpost", "book", "digital", "copy"],
  );
  assert.equal(items[1].margin, null);
  assert.equal(items[3].margin, 13);
  assert.equal(rank([items[1]], [], [], { cap: 10, target: 4 }).length, 0);
});
test("historical hour, seasonal sales, attribution and sell-through inform the allocation", () => {
  const opts = { now: new Date("2026-12-02T10:00Z"), cap: 6, target: 5, rng: () => 0.25 };
  const [top] = rank([item], [order, { ...order, order_status: "refunded" }], [], opts);
  assert.equal(top.platform, "meta");
  assert.equal(top.peak, 10);
  assert.equal(top.budget, 6);
  assert.match(top.reason, /3 units sold .*50% sold through, 3 in this month/);
  assert.ok(
    arm({ sales: 5, spend: 10 }, 10, 5, opts.rng).sample >
      arm({ sales: 0, spend: 10 }, 10, 5, opts.rng).sample,
  );
  assert.deepEqual(rank([item], [], [], { ...opts, cap: 0 }), []);
});
test("paid and organic A/B tracked links are distinct and reuse real photos", () => {
  const social = organic(product);
  const ads = [...social.ads, ...plan.ads];
  assert.equal(new Set(ads.map((a) => a.ref)).size, 5);
  for (const a of ads) assert.equal(new URL(a.url).searchParams.get("ref"), a.ref);
  for (const a of social.ads) assert.ok(a.caption.includes(a.url));
  assert.equal(plan.ads[1].image, product.image_urls[0]);
});
for (const platform of platforms)
  test(`${platform} dry run is serializable, excludes buyers and enables last`, () => {
    const preview = compile({ ...plan, platform }, day(), env);
    assert.deepEqual(preview.missing, []);
    assert.deepEqual(JSON.parse(JSON.stringify(preview)), preview);
    const json = JSON.stringify(preview);
    assert.doesNotMatch(json, /private/);
    assert.match(json, /recent/);
    assert.equal(preview.steps.at(-1).key, "enable");
    assert.equal(preview.steps.filter((s) => /^ad\d/.test(s.key)).length, 2);
  });
test("Meta execution saves remote ID before creating children and never enables after failure", async () => {
  const preview = compile(plan, day(), env),
    calls = [];
  const request = async (url, options) => {
    calls.push(JSON.parse(options.body));
    return { ok: calls.length < 4, json: async () => ({ id: "remote" }) };
  };
  await assert.rejects(
    execute(
      "meta",
      preview,
      async (id) => {
        assert.equal(id, "remote");
        assert.equal(calls.length, 1);
      },
      env,
      request,
    ),
  );
  assert.equal(calls[0].status, "PAUSED");
  assert.equal(calls[1].campaign_id, "remote");
  assert.equal(calls.length, 4);
});
test("verified events: raw signature, timestamp tolerance, order dedupe and actual discount margin", () => {
  const raw = Buffer.from('{"value":51}'),
    secret = "x".repeat(32),
    t = 1700000000;
  const headers = {
    "x-ads-time": String(t),
    "x-ads-signature": crypto.createHmac("sha256", secret).update(`${t}.`).update(raw).digest("hex"),
  };
  assert.ok(verify(raw, headers, secret, t * 1000));
  assert.ok(!verify(raw, headers, secret, (t + 301) * 1000));
  assert.ok(!verify(Buffer.from("changed"), headers, secret, t * 1000));
  const event = fromOrder({ ...order, utm_campaign: plan.ref }, [c]);
  const row = eventRow(event, c);
  assert.equal(row.event_key, eventRow({ ...event, type: "conversion" }, c).event_key);
  assert.equal(row.margin, 27);
  assert.equal(eventRow({ ...event, spend: -1 }, c), null);
  assert.equal(eventRow({ ...event, ref: "unknown" }, c), null);
});
test("CTR requires enough impressions, CPA stops zero-sale losses and Shelfline reports net results", () => {
  const ref = plan.ads[0].ref;
  const rows = [10, 4].map((clicks) => ({ campaign_id: c.id, ref, clicks, impressions: 100, spend: 1 }));
  assert.match(stopReason(c, rows, 5), /Fatigue/);
  assert.equal(stopReason(c, rows.slice(0, 1), 5), null);
  assert.match(stopReason(c, [{ spend: 6 }], 5), /0 sales/);
  const feed = summary([c], rows, []);
  assert.equal(feed.pendingProposals.length, 1);
  assert.equal(feed.ads[0].clicks, 14);
  assert.equal(feed.costPerSale, null);
  assert.equal(totals(rows).profit, -2);
});
test("checkout accepts only server-mapped discounts and preserves the referral trial", () => {
  const params = new URLSearchParams();
  assert.equal(checkout(params, { discount: "NO" }, {}), false);
  assert.ok(checkout(params, { discount: "save", ref: plan.ref }, { SAVE: "promo_123" }));
  assert.equal(params.get("discounts[0][promotion_code]"), "promo_123");
  assert.equal(params.get("metadata[ref]"), plan.ref);
  assert.ok(checkout(params, { referral: "BOSSFRIEND" }, {}));
  assert.equal(params.get("subscription_data[trial_period_days]"), "44");
});
test("consented repeat seeds and sale relays do not send plaintext email", async () => {
  const buyer = { ...order, buyer_email: "test@example.com", raw_data: { ads_consent: true } },
    repeat = { ...buyer, marketplace_order_id: "43" };
  assert.equal(seeds([buyer, repeat]).length, 1);
  assert.equal(seeds([buyer, repeat, { ...buyer, buyer_opt_out: true }]).length, 0);
  const e = {
    ...env,
    GOOGLE_ADS_DEVELOPER_TOKEN: "token",
    GOOGLE_CONVERSION_ACTION: "action",
    META_PIXEL_ID: "pixel",
  };
  const calls = [],
    request = async (url, options) => {
      calls.push(url);
      assert.doesNotMatch(options.body, /example.com/);
      return { ok: true, json: async () => ({}) };
    };
  const sale = { type: "sale", orderId: "42", email: buyer.buyer_email, gclid: "click" };
  await relay(sale, plan, e, request);
  assert.equal(calls.length, 0);
  await relay({ ...sale, consent: true }, plan, e, request);
  assert.equal(calls.length, 2);
  assert.match(calls[1], /123:uploadClickConversions$/);
});
test("research returns only aggregate signals, not library copy or arbitrary generated claims", async () => {
  const counts = await research("cards", "fixture", async () => ({
    ok: true,
    json: async () => ({
      data: [
        {
          ad_delivery_start_time: new Date().toISOString(),
          ad_creative_bodies: ["Gift for a special friend"],
        },
      ],
    }),
  }));
  assert.deepEqual(counts, { gift: 1 });
  assert.equal(await hook(item, counts, async () => ({ text: "BAD CLAIM" })), "A gift idea");
});

test("Meta can derive a lookalike from the repeat seed; no setup IDs leak into the feed", () => {
  const preview = compile(plan, day(), {
    ...env,
    ADS_AUDIENCES: JSON.stringify({ meta: { viewers: "view", recent: "recent" } }),
    META_REPEAT_SEED_ID: "seed-id",
  });
  assert.deepEqual(preview.missing, []);
  assert.equal(preview.steps.find((s) => s.key === "lookalike").body.origin_audience_id, "seed-id");
  assert.doesNotMatch(JSON.stringify(summary([{ ...c, plan: { ...plan, preview } }], [], [])), /seed-id/);
});

test("owner decision uses only the stored preview, checks changed inventory, then requires atomic reservation", async (t) => {
  const original = { ...process.env };
  const instant = Date.parse(day() + "T12:00Z");
  t.mock.method(Date, "now", () => instant);
  t.after(() => {
    for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
    Object.assign(process.env, original);
  });
  Object.assign(process.env, env, {
    PLATFORM_OWNER_TENANT_ID: "tenant",
    ADS_LIVE: "YES",
    ADS_CHANNELS: "meta",
    ADS_FEE_RATE: ".1",
    ADS_DAILY_CAP: "30",
    ADS_MAX_CPA: "5",
    ADS_WEBHOOK_SECRET: "x".repeat(32),
  });
  const stored = { ...c, plan: { ...plan, preview: compile(plan, day(), process.env) } };
  let stock = { ...product, price: 19 },
    claims = 0;
  const db = {
    from(table) {
      return {
        select() {
          return this;
        },
        eq(k, v) {
          if (k === "tenant_id") assert.equal(v, "tenant");
          return this;
        },
        order() {
          return this;
        },
        range() {
          return { data: table === "products" ? [stock] : [] };
        },
        single() {
          return { data: stored };
        },
      };
    },
    rpc(name, args) {
      claims++;
      assert.equal(name, "ads_claim");
      assert.deepEqual(args, { owner_id: "tenant", proposal: c.id, cap: 30 });
      return { data: false };
    },
  };
  const { service } = require("../lib/ads/service");
  assert.throws(() => service("other", db));
  const ads = service("tenant", db);
  await assert.rejects(ads.decide(c.id, "approve"), /Listing changed/);
  assert.equal(claims, 0);
  stock = product;
  await assert.rejects(ads.decide(c.id, "approve"), /cap reached/);
  assert.equal(claims, 1);
  process.env.ADS_LIVE = "OFF";
  await assert.rejects(ads.decide(c.id, "approve"), /disabled/);
  assert.equal(claims, 1);
});

const { sessionParams, paidOrder, recordPaid } = require("../lib/ads/outpost");
const { feedback } = require("../lib/ads/learning");
const storeProduct = { ...product, shipping_type: "flat", shipping_cost: 3 };
const storeEnv = {
  ADS_STRIPE_CODES: JSON.stringify({ SAVE: "promo_123" }),
  ADS_CODE_REFS: JSON.stringify({ SAVE: plan.ads[0].ref }),
};

test("Outpost uses catalog pricing, maps a discount to its ad, and does not trust shopper UTMs", async () => {
  const find = async (ref) => (ref === plan.ads[0].ref ? { plan, status: "active" } : null);
  const params = await sessionParams(
    storeProduct,
    { quantity: 2, discount: " save ", price: 0, utm_source: "fake" },
    find,
    storeEnv,
  );
  assert.equal(params.get("line_items[0][price_data][unit_amount]"), "2000");
  assert.equal(params.get("shipping_options[0][shipping_rate_data][fixed_amount][amount]"), "600");
  assert.equal(params.get("discounts[0][promotion_code]"), "promo_123");
  assert.equal(params.get("metadata[ref]"), plan.ads[0].ref);
  assert.equal(params.get("metadata[utm_campaign]"), plan.ref);
  assert.equal(params.get("metadata[utm_source]"), "meta");
  assert.doesNotMatch(params.toString(), /subscription_data/);
  for (const input of [
    { quantity: 4 },
    { quantity: 0 },
    { discount: "UNKNOWN" },
    { ref: "123bad" },
    { discount: "BOSSFRIEND" },
  ])
    assert.equal(await sessionParams(storeProduct, input, find, storeEnv), null);
  assert.equal(await sessionParams({ ...storeProduct, reserved_quantity: 3 }, {}, find, storeEnv), null);
  assert.equal(
    await sessionParams({ ...storeProduct, sku: "OTHER" }, { code: "SAVE" }, find, storeEnv),
    null,
  );
  assert.equal(await sessionParams(storeProduct, { code: "SAVE" }, async () => c, storeEnv), null);
});

test("Outpost accepts a typed influencer reference and a tracked landing link", async () => {
  const referral = {
    status: "referral",
    plan: { ...plan, ads: [], url: `https://fixture.test/?utm_source=casey&utm_medium=influencer` },
  };
  for (const input of [{ referral: plan.ref.toUpperCase() }, { ref: plan.ref }]) {
    const params = await sessionParams(storeProduct, input, async () => referral, {});
    assert.equal(params.get("metadata[ref]"), plan.ref);
    assert.equal(params.get("metadata[utm_source]"), "casey");
    assert.equal(params.has("discounts[0][promotion_code]"), false);
  }
});

test("Outpost ignores unpaid, unrelated or wrong-mode payments and attributes discounted goods, not shipping", async () => {
  const session = {
    id: "cs_test_fixture",
    mode: "payment",
    livemode: false,
    currency: "usd",
    payment_status: "paid",
    amount_subtotal: 4000,
    total_details: { amount_discount: 600 },
    amount_total: 4100,
    metadata: {
      store: "jardins-outpost",
      sku: product.sku,
      ref: plan.ads[0].ref,
      units: "2",
      utm_campaign: plan.ref,
      code: "SAVE",
    },
  };
  const event = (patch) => ({
    type: "checkout.session.completed",
    created: 1797019200,
    data: { object: { ...session, ...patch } },
  });
  for (const patch of [{ payment_status: "unpaid" }, { metadata: {} }, { livemode: true }])
    assert.equal(paidOrder(event(patch), false), null);
  const order = paidOrder(event({}), false);
  assert.equal(order.total, 41);
  assert.equal(order.subtotal, 34);
  assert.equal(order.tracking.ref, session.metadata.ref);
  const seen = new Map();
  let commits = 0;
  const db = {
    rpc: async (name, { owner_id, payment }) => {
      assert.equal(name, "outpost_record_payment");
      assert.equal(owner_id, "owner");
      assert.deepEqual(payment, order);
      return { data: ++commits === 1 };
    },
  };
  const ads = {
    ingest: async (sale) => {
      assert.ok(commits > 0);
      const row = eventRow(sale, c);
      seen.set(row.event_key, row);
      return true;
    },
  };
  await recordPaid(order, "owner", db, ads);
  await recordPaid(order, "owner", db, ads);
  assert.equal(seen.size, 1);
  assert.equal(seen.get("sale:cs_test_fixture").margin, 18);
  assert.equal(
    fromOrder(
      {
        ads_ref: order.tracking.ref,
        marketplace_order_id: session.id,
        order_items: [{ sku: "CARD", quantity: 2, subtotal: 34 }],
      },
      [c],
    ).value,
    34,
  );
});

test("daily feedback uses yesterday UTC once, ignores proposals and treats missing reporting as unknown", () => {
  const now = new Date("2027-01-01T11:00Z");
  const row = {
    ...c,
    day: "2026-12-31",
    status: "paused",
    profit: 7,
    spend: 5,
    sales: 1,
    plan: { ...plan, expectedReturn: 2 },
  };
  const { lessons, weights } = feedback(
    [
      row,
      { ...row, status: "declined" },
      { ...row, status: "pending" },
      { ...row, day: "2027-01-01" },
      { ...row, day: "2026-12-30", lesson: "saved" },
    ],
    now,
  );
  assert.equal(lessons.length, 1);
  assert.match(lessons[0].text, /predicted \$2.00 profit.*\$7.00.*\$5.00 above/);
  assert.ok(weights("meta", "CARD").channel > 1);
  const missing = feedback([{ ...row, profit: 0, spend: 0, sales: 0 }], now);
  assert.match(missing.lessons[0].text, /cannot judge/);
  assert.deepEqual(missing.weights("meta", "CARD"), { channel: 1, item: 1 });
  assert.equal(feedback([{ ...row, lesson: "already saved" }], now).lessons.length, 0);
});

test("past profit surprises change channel preference with identical Thompson draws, without raising caps", () => {
  const opts = {
    now: new Date("2026-12-12T11:00Z"),
    cap: 4,
    target: 5,
    channels: ["meta", "google"],
    rng: () => 0.4,
  };
  function flight(platform, expectedReturn) {
    return {
      ...c,
      day: "2026-12-11",
      status: "paused",
      plan: { ...plan, platform, expectedReturn },
      profit: 7,
      spend: 5,
      sales: 1,
    };
  }
  const ranked = rank([item], [], [flight("meta", 20), flight("google", 1)], opts);
  assert.equal(ranked[0].platform, "google");
  assert.ok(ranked[0].learned.channel > 1);
  assert.ok(ranked[1].learned.channel < 1);
  assert.ok(ranked.every((row) => row.budget <= 4));
});

test("ads morning dry run posts nothing, saves nothing, and says so", async () => {
  const { service } = require("../lib/ads/service");
  process.env.PLATFORM_OWNER_TENANT_ID = "owner-1";
  process.env.PLATFORM_OWNER_TENANT_ID = "owner-1";
  const savedLessons = [];
  const inserts = [];
  const chain = {
    select() {
      return chain;
    },
    eq() {
      return chain;
    },
    order() {
      return chain;
    },
    limit() {
      return chain;
    },
    contains() {
      return chain;
    },
    range() {
      return { data: [], error: null };
    },
    single() {
      return { data: null, error: null };
    },
    then(resolve) {
      resolve({ data: [], error: null });
    },
  };
  const db = {
    from(table) {
      return new Proxy(
        {},
        {
          get(_t, prop) {
            if (prop === "insert")
              return (row) => {
                inserts.push({ table, row });
                return { data: row, error: null };
              };
            if (prop === "upsert" || prop === "update") return () => ({ data: [], error: null });
            if (prop === "then") return undefined;
            return () => chain;
          },
        },
      );
    },
  };
  const generate = async () => "fixture hook";
  const dry = await service("owner-1", db).morning(
    [],
    generate,
    async (lesson) => {
      savedLessons.push(lesson);
      return { added: null };
    },
    { dryRun: true },
  );
  assert.match(dry.detail, /Dry run: no daily posts and no catalog pushes/);
  assert.deepEqual(savedLessons, []);
  assert.deepEqual(inserts, []);
  const wet = await service("owner-1", db).morning(
    [],
    generate,
    async (lesson) => {
      savedLessons.push(lesson);
      return { added: null };
    },
    { dryRun: false },
  );
  assert.doesNotMatch(wet.detail, /Dry run: no daily posts/);
});
