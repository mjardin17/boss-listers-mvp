const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { loadTsModule } = require("./helpers/load-ts");

const tools = loadTsModule("lib/buddy/tools.ts");
const brain = loadTsModule("lib/buddy/brain.ts");
const lessons = loadTsModule("lib/buddy/lessons.ts");
const router = loadTsModule("lib/assistant/providerRouter.ts");

const products = [
  { sku: "IH-1", title: "Transformers Optimus Prime", price: 40, quantity: 1, status: "active" },
  { sku: "IH-2", title: "Blue denim jacket", price: 25, quantity: 2, status: "draft" },
];
const deps = {
  listProducts: async () => products,
  listOrders: async () => [
    { marketplace: "ebay", total: 20, created_at: "x" },
    { marketplace: "etsy", order_total: 5 },
  ],
};

test("inventory search and summary read real rows", async () => {
  const s = await tools.runTool("inventory_search", { query: "transformers" }, deps);
  assert.equal(s.result.found, 1);
  const sum = await tools.runTool("inventory_summary", {}, deps);
  assert.equal(sum.result.units, 3);
});

test("sales_recent adds up orders using platform sold dates, not ingestion dates", async () => {
  const d = {
    ...deps,
    now: () => Date.parse("2026-12-11T12:00:00Z"),
    listOrders: async () => [
      { marketplace: "ebay", total: 20, created_at: "2026-12-11T11:00:00Z", sold_at: "2026-12-10T11:00:00Z" },
      {
        marketplace: "etsy",
        order_total: 5,
        created_at: "2026-12-11T10:00:00Z",
        sold_at: "2026-12-09T10:00:00Z",
      },
    ],
  };
  const r = await tools.runTool("sales_recent", { days: 7 }, d);
  assert.equal(r.result.orders, 2);
  assert.equal(r.result.revenue, 25);
});

test("price and post are proposals only, never executed", async () => {
  const p = await tools.runTool("propose_price", { sku: "IH-1", price: 35 }, deps);
  assert.equal(p.action.type, "set_price");
  assert.equal(p.action.to, 35);
  const bad = await tools.runTool("propose_price", { sku: "IH-1", price: -1 }, deps);
  assert.ok(!bad.action);
  const post = await tools.runTool(
    "propose_post",
    { sku: "IH-2", platforms: "ebay and Depop, tiktok" },
    deps,
  );
  assert.deepEqual(post.action.platforms, ["ebay", "depop", "tiktok-shop"]);
  const none = await tools.runTool("propose_post", { sku: "nope", platforms: ["ebay"] }, deps);
  assert.ok(!none.action);
});

test("stale inventory only proposes a price drop and relist after 30 days, never executes", async () => {
  const fixed = Date.parse("2026-12-11T12:00:00Z");
  const d = {
    ...deps,
    now: () => fixed,
    listProducts: async () => [
      {
        sku: "OLD-1",
        title: "Real jacket",
        price: 20,
        quantity: 1,
        status: "active",
        updated_at: "2026-10-01T00:00:00Z",
      },
      { sku: "NEW-1", title: "Fresh item", price: 10, status: "active", updated_at: "2026-12-01T00:00:00Z" },
    ],
  };
  const r = await tools.runTool("stale_inventory", { days: 30 }, d);
  assert.equal(r.result.found, 1);
  assert.equal(r.actions.length, 1);
  assert.equal(r.actions[0].to, 18);
  assert.match(r.result.note, /relist operation is not exposed/);
});
test("cross-post bundles Whatnot, Etsy and Facebook into one approval action", async () => {
  const r = await tools.runTool("crosspost_draft", { sku: "IH-1" }, deps);
  assert.equal(r.action.type, "post_listing");
  assert.deepEqual(r.action.platforms, ["whatnot", "etsy", "facebook"]);
});
test("price check uses returned sold evidence only; shipping labels and watcher offers fail honestly", async () => {
  const d = {
    ...deps,
    priceCheck: async () => ({ source: "fixture-ebay-sold", soldCount: 3, medianSold: 24.5 }),
  };
  const price = await tools.runTool("price_check", { sku: "IH-1" }, d);
  assert.equal(price.result.medianSold, 24.5);
  const no = await tools.runTool("price_check", { sku: "IH-1" }, deps);
  assert.equal(no.result.available, false);
  const ship = await tools.runTool(
    "shipping_status",
    { orderId: "o1" },
    {
      ...deps,
      listOrders: async () => [{ id: "o1", marketplace: "ebay", fulfillment_status: "NOT_STARTED" }],
    },
  );
  assert.equal(ship.result.labelPurchaseAvailable, false);
  assert.match(ship.result.note, /bought only from the daily shipping plan approval/);
  assert.equal((await tools.runTool("watcher_offers", {}, deps)).result.available, false);
});
test("sale-to-Short suggestion uses a real order and overlapping in-stock inventory only", async () => {
  const d = {
    ...deps,
    listOrders: async () => [
      {
        marketplace_order_id: "sale-1",
        created_at: "2026-12-10",
        order_items: [{ title: "Transformers Optimus Prime" }],
      },
    ],
  };
  const r = await tools.runTool("short_suggestion", { orderId: "sale-1" }, d);
  assert.equal(r.result.suggestion.sku, "IH-1");
  assert.match(r.result.suggestedPath, /format=short/);
  const missing = await tools.runTool("short_suggestion", { orderId: "missing" }, d);
  assert.ok(missing.result.error);
});
test("morning money reports real sold dates and concrete unshipped records", async () => {
  const now = Date.parse("2026-12-11T12:00:00Z");
  const d = {
    ...deps,
    now: () => now,
    listProducts: async () => [],
    listOrders: async (since) => [
      {
        id: "yesterday",
        marketplace: "ebay",
        created_at: "2026-12-11T08:00:00Z",
        sold_at: "2026-12-10T16:00:00Z",
        total: 12,
      },
      {
        id: "today",
        marketplace: "etsy",
        created_at: "2026-12-11T08:00:00Z",
        sold_at: "2026-12-11T08:00:00Z",
        total: 99,
      },
      {
        id: "ship",
        marketplace_order_id: "ship",
        marketplace: "ebay",
        created_at: "2026-12-10T16:00:00Z",
        sold_at: "2026-12-10T16:00:00Z",
        fulfillment_status: "NOT_STARTED",
        order_items: [{ title: "Blue coat" }],
      },
    ],
  };
  const r = await tools.runTool("morning_money", {}, d);
  assert.equal(r.result.orders, 2);
  assert.equal(r.result.revenue, 12);
  assert.equal(
    r.result.toShip.some((o) => o.id === "ship"),
    true,
  );
});

test("store changes and Lovable requests are proposal cards only", async () => {
  const enriched = [
    { sku: "ORN-1", title: "Holiday ornaments", status: "active", price: 12, published: true },
    { sku: "ORN-2", title: "Glass ornaments", status: "active", price: 14, published: true },
  ];
  const d = { ...deps, listProducts: async () => enriched };
  const sale = await tools.runTool(
    "propose_store_edit",
    { query: "ornaments", field: "on_sale", value: true },
    d,
  );
  assert.equal(sale.actions.length, 2);
  assert.equal(sale.actions[0].type, "store_edit");
  assert.equal(sale.actions[0].changes.on_sale, true);
  const req = await tools.runTool("propose_store_request", { text: "Add a holiday landing page" }, d);
  assert.equal(req.action.type, "store_request");
  assert.match(req.action.summary, /not sent/);
});
test("manual collector and Marketplace copy contains only real item data and is never posted", async () => {
  const d = {
    ...deps,
    listProducts: async () => [
      {
        sku: "C-1",
        title: "Vintage Ornament",
        price: 9.5,
        condition: "Used",
        description: "Hand-painted glass",
        slug: "ornament",
        status: "draft",
      },
    ],
  };
  const r = await tools.runTool("make_manual_promo_draft", { sku: "C-1", target: "collector group" }, d);
  assert.match(r.result.draft, /Vintage Ornament/);
  assert.match(r.result.draft, /\$9\.50/);
  assert.match(r.result.draft, /Hand-painted glass/);
  assert.match(r.result.draft, /jardinsoutpost\.pages\.dev\/product\/ornament/);
  assert.match(r.result.note, /never posted|no platform API/);
});
test("promotion proposals use real active published stock and require explicit confirmation", async () => {
  const d = {
    ...deps,
    listProducts: async () => [
      {
        sku: "PROMO-1",
        title: "Real item",
        price: 19,
        quantity: 1,
        status: "active",
        published: true,
        featured: true,
        image_url: "https://img.test/item.jpg",
      },
    ],
  };
  const photo = await tools.runTool("propose_daily_photo", {}, d);
  assert.equal(photo.action.type, "daily_social_post");
  const short = await tools.runTool("propose_daily_short", {}, d);
  assert.equal(short.action.type, "tiktok_inbox_short");
  const c = await tools.runTool("promotion_capabilities", {}, d);
  assert.equal(c.result.dailyScheduler, false);
  assert.equal(c.result.pinterestPhotoPosting, false);
});
test("Buddy chat keeps paid providers held unless Buddy Lounge explicitly allows them", async () => {
  assert.ok(router.PROVIDER_ORDER.includes("deepseek"));
  const held = brain.providerHold(false);
  assert.ok(held("openai") && held("anthropic"));
  assert.ok(held("deepseek"));
  assert.equal(held("groq"), null);
  assert.equal(brain.providerHold(true)("openai"), null);
});

test("a buddy turn runs a tool then answers, and a proposal makes a card", async () => {
  const replies = [
    JSON.stringify({ tool: "inventory_search", args: { query: "jacket" } }),
    JSON.stringify({ tool: "propose_price", args: { sku: "IH-2", price: 22 } }),
    JSON.stringify({ reply: "Lined up $22." }),
  ];
  const fetchImpl = async (url) =>
    url.endsWith("/api/tags")
      ? { ok: true, status: 200, json: async () => ({ models: [] }) }
      : {
          ok: true,
          status: 200,
          text: async () => "",
          json: async () => ({ candidates: [{ content: { parts: [{ text: replies.shift() }] } }] }),
        };
  const out = await brain.buddyTurn(
    [{ role: "user", text: "fix the jacket price" }],
    { page: "/stock", lessons: [], allowPaid: false },
    deps,
    { env: { GEMINI_API_KEY: "test" }, fetchImpl },
  );
  assert.equal(out.reply, "Lined up $22.");
  assert.equal(out.actions.length, 1);
});

test("lessons are saved, deduped, cleaned and used in the prompt", () => {
  process.env.BUDDY_LESSONS_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "buddy-")), "l.json");
  const a = lessons.saveLesson({
    kind: "avoid",
    text: "Never list jeans without the waist  size. key gsk_abcdefghijklmnop1234",
  });
  assert.ok(a.added && !a.added.text.includes("gsk_"));
  assert.equal(lessons.saveLesson({ text: a.added.text }).added, null);
  assert.ok(
    brain.buildSystem({ page: "/cards", lessons: lessons.loadLessons(), allowPaid: false }).includes("waist"),
  );
  assert.ok(lessons.looksLikeCorrection("No, that is the wrong price"));
  assert.ok(!lessons.looksLikeCorrection("what sold this week"));
});

test("lounge paid switch fails closed", async () => {
  delete process.env.CHAT_ALLOW_PAID;
  assert.equal(
    await lessons.loungeAllowsPaid(async () => {
      throw new Error("off");
    }),
    false,
  );
  assert.equal(
    await lessons.loungeAllowsPaid(async () => ({ ok: true, json: async () => ({ allow_paid: true }) })),
    true,
  );
});

test("the buddy can open the storefronts page, and only known pages", async () => {
  const ok = await tools.runTool("open_page", { page: "Storefronts" }, deps);
  assert.equal(ok.navigate, "/storefronts");
  assert.equal((await tools.runTool("open_page", { page: "/store" }, deps)).navigate, "/storefronts");
  const bad = await tools.runTool("open_page", { page: "https://evil.example" }, deps);
  assert.equal(bad.navigate, undefined);
  const replies = [
    JSON.stringify({ tool: "open_page", args: { page: "storefronts" } }),
    JSON.stringify({ reply: "Here are your storefronts." }),
  ];
  const fetchImpl = async (url) =>
    url.endsWith("/api/tags")
      ? { ok: true, status: 200, json: async () => ({ models: [] }) }
      : {
          ok: true,
          status: 200,
          text: async () => "",
          json: async () => ({ candidates: [{ content: { parts: [{ text: replies.shift() }] } }] }),
        };
  const out = await brain.buddyTurn(
    [{ role: "user", text: "pull up my storefronts" }],
    { page: "/home", lessons: [], allowPaid: false },
    deps,
    { env: { GEMINI_API_KEY: "test" }, fetchImpl },
  );
  assert.equal(out.navigate, "/storefronts");
});

test("parcel sizes and label caps are confirm cards only", async () => {
  const p = await tools.runTool(
    "set_parcel",
    { sku: "IH-1", weightLb: 2, lengthIn: 9, widthIn: 6, heightIn: 4 },
    deps,
  );
  assert.equal(p.action.type, "set_parcel");
  assert.equal(p.action.changes.weight_lb, 2);
  assert.match(p.result.note, /confirm/i);
  const part = await tools.runTool("set_parcel", { sku: "IH-1", weightLb: 1.5 }, deps);
  assert.deepEqual(Object.keys(part.action.changes), ["weight_lb"]);
  const noItem = await tools.runTool("set_parcel", { sku: "NOPE", weightLb: 1 }, deps);
  assert.ok(noItem.result.error);
  const cap = await tools.runTool("set_label_cap", { amountUsd: 40 }, deps);
  assert.equal(cap.action.type, "set_label_cap");
  assert.equal(cap.action.amountUsd, 40);
  assert.match(cap.action.summary, /\$40\.00/);
  const bad = await tools.runTool("set_label_cap", { amountUsd: -1 }, deps);
  assert.ok(bad.result.error);
});
