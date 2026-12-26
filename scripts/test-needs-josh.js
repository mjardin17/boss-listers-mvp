"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { collectNeedsJosh } = require("../lib/buddy/needsJosh");
const { shelflineConfig } = require("../lib/readOnlyFeed");

/** Supabase-shaped fake: fixed rows per table, chainable reads. `failing`
 * tables answer their reads with an error instead of rows. */
function fakeDb({ tables = {}, failing = [] } = {}) {
  return {
    from(table) {
      const data = tables[table] || [];
      const broken = failing.includes(table);
      const builder = {
        select() {
          return builder;
        },
        eq() {
          return builder;
        },
        limit() {
          return builder;
        },
        maybeSingle() {
          return {
            data: broken ? null : data[0] || null,
            error: broken ? { message: "down" } : null,
          };
        },
        then(resolve) {
          resolve({
            data: broken ? null : data.map((row) => ({ ...row })),
            error: broken ? { message: 'relation "products" does not exist' } : null,
          });
        },
      };
      return builder;
    },
  };
}

const EMPTY_ENV = {
  SUPABASE_URL: "https://db.example",
  SUPABASE_SERVICE_ROLE_KEY: "k".repeat(60),
  PLATFORM_OWNER_TENANT_ID: "owner-1",
  EBAY_CLIENT_ID: "e",
  EBAY_CLIENT_SECRET: "e",
  NEXT_PUBLIC_EBAY_RUNAME: "e",
  ETSY_KEYSTRING: "e",
  ETSY_SHARED_SECRET: "e",
  ETSY_REDIRECT_URI: "e",
  AMAZON_CLIENT_ID: "e",
  AMAZON_CLIENT_SECRET: "e",
  FB_ACCESS_TOKEN: "e",
  FB_PAGE_ID: "e",
  FACEBOOK_APP_ID: "e",
  FACEBOOK_APP_SECRET: "e",
  IG_USER_ID: "e",
  IG_ACCESS_TOKEN: "e",
  INSTAGRAM_CLIENT_ID: "e",
  INSTAGRAM_CLIENT_SECRET: "e",
  TIKTOK_SHOP_APP_KEY: "e",
  TIKTOK_SHOP_APP_SECRET: "e",
  TIKTOK_SHOP_SERVICE_ID: "e",
  TIKTOK_CLIENT_KEY: "e",
  TIKTOK_CLIENT_SECRET: "e",
  PINTEREST_ACCESS_TOKEN: "e",
  PINTEREST_BOARD_ID: "e",
  WHATNOT_API_TOKEN: "e",
  WOOCOMMERCE_STORE_URL: "e",
  WOOCOMMERCE_CONSUMER_KEY: "e",
  WOOCOMMERCE_CONSUMER_SECRET: "e",
  BONANZA_DEV_ID: "e",
  BONANZA_CERT_ID: "e",
  BONANZA_ACCESS_TOKEN: "e",
  STRIPE_SECRET_KEY: "e",
  STRIPE_WEBHOOK_SECRET: "e",
  PAYHIP_API_KEY: "e",
  SHIPPO_API_TOKEN: "shippo",
  SHIPPO_ADDRESS_FROM:
    '{"name":"Josh","street1":"1 Main St","city":"New Bedford","state":"MA","zip":"02740"}',
  ADS_DAILY_CAP: "40",
  ADS_MAX_CPA: "8",
};

const COMPLETE_TABLES = {
  pricing_settings: [{ tenant_id: "owner-1" }],
  shipping_settings: [{ tenant_id: "owner-1", daily_label_cap: 40 }],
  offer_rules: [{ sku: "mug", enabled: true }],
  connection_keeper_status: [{ id: "ebay", status: "ok", checked_at: "2026-12-13T00:00:00Z" }],
  products: [{ sku: "a", cost: 4, tenant_id: "owner-1" }, { sku: "b", cost: 9, tenant_id: "owner-1" }],
};

test("a complete setup answers that nothing needs Josh", async () => {
  const out = await collectNeedsJosh({ db: fakeDb({ tables: COMPLETE_TABLES }), env: EMPTY_ENV });
  assert.deepEqual(out.counts, { connection: 0, key: 0, setting: 0 });
  assert.deepEqual(out.items, []);
});

test("missing settings become one plain item each, with the why", async () => {
  const out = await collectNeedsJosh({ db: fakeDb({ tables: {} }), env: EMPTY_ENV });
  const byId = new Map(out.items.map((item) => [item.id, item]));
  assert.match(
    byId.get("setting-margin").why,
    /Repricing, relists, bundle offers and Best Offer rules all stay off/,
  );
  assert.match(
    byId.get("setting-label-cap").why,
    /Approvals buy real labels; without a cap there is no spending limit/,
  );
  assert.match(byId.get("setting-offer-rules").why, /Rules start off/);
  assert.equal(byId.get("setting-shippo-token"), undefined);
  assert.equal(byId.get("setting-ads-limits"), undefined);
  for (const item of out.items) assert.equal(typeof item.why, "string");
});

test("disabled offer rules are named, not silently ignored", async () => {
  const out = await collectNeedsJosh({
    db: fakeDb({
      tables: {
        ...COMPLETE_TABLES,
        offer_rules: [
          { sku: "mug", enabled: false },
          { sku: "rug", enabled: false },
        ],
      },
    }),
    env: EMPTY_ENV,
  });
  const off = out.items.find((item) => item.id === "setting-offer-rules-off");
  assert.match(off.title, /2 Best Offer rules are still off/);
  assert.match(off.why, /nothing is answered while the rules stay off/);
});

test("a broken connection lands as a reconnect item with the keeper's plain words", async () => {
  const out = await collectNeedsJosh({
    db: fakeDb({
      tables: {
        ...COMPLETE_TABLES,
        connection_keeper_status: [{ id: "ebay", status: "expired", checked_at: "2026-12-13T00:00:00Z" }],
      },
    }),
    env: EMPTY_ENV,
  });
  assert.equal(out.counts.connection, 1);
  const item = out.items[0];
  assert.equal(item.kind, "connection");
  assert.match(item.title, /Reconnect eBay/);
  assert.match(item.why, /Reconnect this account to renew its authorization/);
  assert.equal(item.actionUrl, "/key-station?site=ebay&mode=reconnect");
  assert.equal(
    out.items.findIndex((i) => i.kind === "connection"),
    0,
    "reconnects sort first",
  );
});

test("Amazon, Etsy and TikTok Shop are never flagged, even from an old broken snapshot row", async () => {
  const out = await collectNeedsJosh({
    db: fakeDb({
      tables: {
        ...COMPLETE_TABLES,
        connection_keeper_status: [
          { id: "etsy", status: "expired", checked_at: "2026-12-13T00:00:00Z" },
          { id: "amazon", status: "broken", checked_at: "2026-12-13T00:00:00Z" },
          { id: "tiktok-shop", status: "broken", checked_at: "2026-12-13T00:00:00Z" },
        ],
      },
    }),
    env: EMPTY_ENV,
  });
  assert.equal(out.counts.connection, 0);
  const text = JSON.stringify(out);
  assert.equal(/Reconnect Etsy|Reconnect Amazon|Reconnect TikTok Shop/.test(text), false);
  assert.equal(/Add Etsy app keys|Add Amazon Seller Central app keys|Add TikTok Shop keys/.test(text), false);
});

test("missing keys are named, never valued, and sorted between connections and settings", async () => {
  const env = { ...EMPTY_ENV };
  delete env.PINTEREST_ACCESS_TOKEN;
  delete env.PINTEREST_BOARD_ID;
  const out = await collectNeedsJosh({ db: fakeDb({ tables: COMPLETE_TABLES }), env });
  assert.equal(out.counts.key, 1);
  const item = out.items[0];
  assert.equal(item.id, "key-pinterest");
  assert.equal(item.kind, "key");
  assert.match(item.title, /Add Pinterest keys/);
  assert.match(item.why, /Pinterest posting stops/);
  const text = JSON.stringify(out);
  assert.equal(text.includes("PINTEREST_ACCESS_TOKEN="), false);
});

test("Shippo and ad-cap settings come from the environment", async () => {
  const out = await collectNeedsJosh({
    db: fakeDb({ tables: COMPLETE_TABLES }),
    env: {
      ...EMPTY_ENV,
      SHIPPO_API_TOKEN: "",
      ADS_DAILY_CAP: "",
      SHIPPO_ADDRESS_FROM: "",
      REPEAT_BUYER_HASH_SECRET: "",
    },
  });
  const byId = new Map(out.items.map((item) => [item.id, item]));
  assert.match(byId.get("setting-shippo-token").why, /stay estimates/);
  assert.equal(
    byId.get("setting-shippo-address"),
    undefined,
    "pickup address only matters once Shippo exists",
  );
  const noToken = await collectNeedsJosh({
    db: fakeDb({ tables: COMPLETE_TABLES }),
    env: { ...EMPTY_ENV, SHIPPO_API_TOKEN: "s", SHIPPO_ADDRESS_FROM: "" },
  });
  assert.match(noToken.items.find((i) => i.id === "setting-shippo-address").why, /pickup address/);
  assert.match(byId.get("setting-ads-limits").why, /never proposes a paid test without limits/);
  assert.equal(
    byId.get("setting-repeat-buyer-secret"),
    undefined,
    "the service key covers the hashing secret",
  );
});

test("a storage failure says the settings could not be read instead of crashing", async () => {
  const db = {
    from() {
      return {
        select() {
          return this;
        },
        limit() {
          return this;
        },
        maybeSingle() {
          return { data: null, error: { message: "down" } };
        },
        then(resolve) {
          resolve({ data: null, error: { message: "down" } });
        },
      };
    },
  };
  const out = await collectNeedsJosh({ db, env: EMPTY_ENV });
  const storage = out.items.find((item) => item.id === "storage");
  assert.match(storage.why, /SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY/);
});

test("readable products mean no listing-health item", async () => {
  const out = await collectNeedsJosh({ db: fakeDb({ tables: COMPLETE_TABLES }), env: EMPTY_ENV });
  assert.equal(out.items.find((item) => item.id === "setting-listing-health"), undefined);
  assert.deepEqual(out.counts, { connection: 0, key: 0, setting: 0 });
});

test("unreadable products (listing health) names the migration as a Josh item", async () => {
  const out = await collectNeedsJosh({
    db: fakeDb({ tables: COMPLETE_TABLES, failing: ["products"] }),
    env: EMPTY_ENV,
  });
  const byId = new Map(out.items.map((item) => [item.id, item]));
  const item = byId.get("setting-listing-health");
  assert.ok(item, "expected a listing-health migration item");
  assert.equal(item.kind, "setting");
  assert.match(item.title, /listing health migration/);
  assert.match(item.why, /products table/);
  assert.match(item.why, /shipping saver/);
  assert.deepEqual(out.counts, { connection: 0, key: 0, setting: 1 });
  for (const entry of out.items) assert.equal(typeof entry.why, "string");
});

test("products that already have a cost add no Josh item", async () => {
  const out = await collectNeedsJosh({ db: fakeDb({ tables: COMPLETE_TABLES }), env: EMPTY_ENV });
  assert.equal(out.items.find((item) => item.id === "setting-missing-costs"), undefined);
  assert.deepEqual(out.counts, { connection: 0, key: 0, setting: 0 });
});

test("products missing a cost become one Josh item with the count and a link", async () => {
  const out = await collectNeedsJosh({
    db: fakeDb({
      tables: { ...COMPLETE_TABLES, products: [
        { sku: "a", cost: 4, tenant_id: "owner-1" },
        { sku: "b", cost: null, tenant_id: "owner-1" },
        { sku: "c", cost: "", tenant_id: "owner-1" },
      ] },
    }),
    env: EMPTY_ENV,
  });
  const item = out.items.find((i) => i.id === "setting-missing-costs");
  assert.ok(item, "expected a fill-in-costs Josh item");
  assert.equal(item.kind, "setting");
  assert.match(item.title, /Fill in item costs \(2\)/);
  assert.match(item.why, /cost/);
  assert.equal(item.actionUrl, "/costs");
  assert.deepEqual(out.counts, { connection: 0, key: 0, setting: 1 });
});

test("the feed and Buddy Live both surface the same list", () => {
  const overview = require("node:fs").readFileSync(
    require("node:path").join(__dirname, "../pages/api/empire/overview.js"),
    "utf8",
  );
  assert.match(overview, /needsJosh/);
  assert.match(overview, /collectNeedsJosh/);
  const live = require("node:fs").readFileSync(
    require("node:path").join(__dirname, "../pages/buddy-live.js"),
    "utf8",
  );
  assert.match(live, /BuddyNeedsJosh/);
  assert.match(live, /BuddyBrowser/);
  const needsJoshUi = require("node:fs").readFileSync(
    require("node:path").join(__dirname, "../components/BuddyNeedsJosh.js"),
    "utf8",
  );
  assert.match(needsJoshUi, /Let Buddy do it/);
  assert.match(needsJoshUi, /buddy-browser-start/);
  const endpoint = require("node:fs").readFileSync(
    require("node:path").join(__dirname, "../pages/api/buddy/needs-josh.js"),
    "utf8",
  );
  assert.match(endpoint, /requireOwnerSession/);
  assert.match(endpoint, /collectNeedsJosh/);
  const config = shelflineConfig({ APP_URL: "https://boss.example.com" });
  assert.equal(config.appUrl, "https://boss.example.com");
});
