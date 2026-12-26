"use strict";
// Stock Photo Finder: free-source search (Openverse + Wikimedia Commons +
// existing catalog lookups), plain licence words, New-only gating, and a
// tap-to-use apply that makes the chosen photo photo 1 while Josh's own
// photos stay after it. All HTTP is fake; real data only, nothing auto-applies.
const test = require("node:test");
const assert = require("node:assert/strict");

const { stockPhotoChanges, MAX_PHOTOS } = require("../lib/stockList");
const {
  stockPhotoEligibility, plainLicence, wikimediaLicence,
  searchStockPhotos, applyStockPhoto, USED_WARNING,
} = require("../lib/stockPhotoFinder");

const NOW = Date.parse("2026-12-25T11:00:00.000Z");
const json = (data, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => data,
  text: async () => JSON.stringify(data),
});

function fakeFetch({ openverse = "good", wikimedia = "good" } = {}) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const text = String(url);
    calls.push({ url: text, method: options.method || "GET" });
    if (text.startsWith("https://api.openverse.org/")) {
      if (openverse === "down") throw new Error("ECONNRESET");
      return json({
        results: [
          { title: "Red sneaker product shot", url: "https://images.example.test/ov-by.jpg", foreign_landing_url: "https://openverse.example.test/photos/1", license: "by", license_version: "4.0", creator: "Fixture Photographer" },
          { title: "Sneaker on white", url: "https://images.example.test/ov-cc0.jpg", foreign_landing_url: "https://openverse.example.test/photos/2", license: "cc0", license_version: "1.0", creator: null },
          { title: "Non-commercial sneaker", url: "https://images.example.test/ov-nc.jpg", foreign_landing_url: "https://openverse.example.test/photos/3", license: "by-nc", license_version: "4.0", creator: "Someone" },
          { title: "Sneaker side view", url: "https://images.example.test/ov-bysa.jpg", foreign_landing_url: "https://openverse.example.test/photos/4", license: "by-sa", license_version: "3.0", creator: "Another Photographer" },
        ],
      });
    }
    if (text.startsWith("https://commons.wikimedia.org/")) {
      if (wikimedia === "down") return json({}, 503);
      return json({
        query: {
          pages: {
            1: { title: "File:Red running shoe.jpg", imageinfo: [{ url: "https://upload.example.test/wm-bysa.jpg", thumburl: "https://upload.example.test/wm-bysa-thumb.jpg", descriptionurl: "https://commons.example.test/File:Red_running_shoe.jpg", extmetadata: { LicenseShortName: { value: "CC BY-SA 4.0" }, Artist: { value: "<a href=\"#\">Wiki Shooter</a>" } } }] },
            2: { title: "File:Shoe NC.jpg", imageinfo: [{ url: "https://upload.example.test/wm-nc.jpg", descriptionurl: "https://commons.example.test/File:Shoe_NC.jpg", extmetadata: { LicenseShortName: { value: "CC BY-NC 4.0" } } }] },
            3: { title: "File:Duplicate shoe.jpg", imageinfo: [{ url: "https://images.example.test/ov-by.jpg", descriptionurl: "https://commons.example.test/File:Dup.jpg", extmetadata: { LicenseShortName: { value: "CC BY 4.0" } } }] },
          },
        },
      });
    }
    throw new Error(`unexpected URL ${text}`);
  };
  return { calls, fetchImpl };
}

const NEW_ITEM = { sku: "NEW-1", title: "Red Running Shoes", brand: "Acme", condition: "New", image_url: "https://img.example.test/own-tag.jpg", image_urls: ["https://img.example.test/own-tag.jpg", "https://img.example.test/own-condition.jpg"], photo_sources: [], updated_at: "t1" };

test("eligibility: only New / New with tags may use a stock photo; used items get the real-photos warning", () => {
  assert.deepEqual(stockPhotoEligibility({ condition: "New" }), { eligible: true });
  assert.deepEqual(stockPhotoEligibility({ condition: "new with tags" }), { eligible: true });
  assert.deepEqual(stockPhotoEligibility({ condition: " NEW " }), { eligible: true });
  const used = stockPhotoEligibility({ condition: "Used" });
  assert.equal(used.eligible, false);
  assert.match(used.warning, /real photos of the actual item/);
  assert.match(used.warning, /reference/);
  assert.equal(USED_WARNING.includes("eBay"), true);
  assert.equal(stockPhotoEligibility({ condition: "Like new" }).eligible, false);
  assert.equal(stockPhotoEligibility({ condition: "New in box" }).eligible, false);
  assert.match(stockPhotoEligibility({ condition: "" }).warning, /Set the condition to New/);
  assert.match(stockPhotoEligibility({}).warning, /New or New with tags/);
});

test("licence words: free licences map to plain words; NC/ND/non-free are refused", () => {
  assert.match(plainLicence("cc0").label, /no credit needed/);
  assert.match(plainLicence("by", "4.0").label, /credit to the creator/);
  assert.match(plainLicence("by-sa", "3.0").label, /share-alike/);
  assert.equal(plainLicence("by-nc"), null);
  assert.equal(plainLicence("all-rights-reserved"), null);
  assert.match(wikimediaLicence("CC BY-SA 4.0").label, /CC BY-SA 4\.0/);
  assert.match(wikimediaLicence("Public domain").label, /public domain/i);
  assert.equal(wikimediaLicence("CC BY-NC 4.0"), null);
  assert.equal(wikimediaLicence("CC BY-ND 3.0"), null);
  assert.equal(wikimediaLicence("Non-free"), null);
});

test("search: Openverse + Wikimedia free candidates only, deduped, capped, with source + licence", async () => {
  const { calls, fetchImpl } = fakeFetch();
  const out = await searchStockPhotos(NEW_ITEM, { fetchImpl });
  assert.equal(out.ok, true);
  assert.equal(out.eligible, true);
  assert.equal(out.query, "Acme Red Running Shoes");
  assert.ok(out.candidates.length >= 3 && out.candidates.length <= 6, `expected 3-6 candidates, got ${out.candidates.length}`);
  const urls = out.candidates.map((c) => c.url);
  assert.equal(new Set(urls).size, urls.length, "candidates are deduped");
  assert.equal(urls.includes("https://images.example.test/ov-nc.jpg"), false, " NC licence must never be offered");
  assert.equal(urls.includes("https://upload.example.test/wm-nc.jpg"), false);
  for (const c of out.candidates) {
    assert.ok(c.source.length > 2, "every candidate names its source");
    assert.ok(c.licence.length > 2, "every candidate states its licence");
    assert.match(c.url, /^https:\/\//);
  }
  const by = out.candidates.find((c) => c.url.endsWith("ov-by.jpg"));
  assert.match(by.source, /Openverse — photo by Fixture Photographer/);
  assert.match(by.licence, /CC BY 4\.0/);
  const wm = out.candidates.find((c) => c.url.endsWith("wm-bysa.jpg"));
  assert.match(wm.source, /Wikimedia Commons — photo by Wiki Shooter/);
  assert.match(wm.licence, /share-alike/);
  assert.equal(calls.length, 2, "exactly one call per free source, nothing posted");
  assert.ok(calls.every((c) => c.method === "GET"));
  assert.match(calls[0].url, /license_type=commercial/);
});

test("search: used items never search — warning only, zero HTTP calls", async () => {
  const { calls, fetchImpl } = fakeFetch();
  const out = await searchStockPhotos({ ...NEW_ITEM, condition: "Used" }, { fetchImpl });
  assert.equal(out.ok, true);
  assert.equal(out.eligible, false);
  assert.equal(out.candidates.length, 0);
  assert.match(out.warning, /real photos of the actual item/);
  assert.equal(calls.length, 0);
});

test("search: the blocked Base Set 2 Charizard 4/130 is refused before any call and never named", async () => {
  const { calls, fetchImpl } = fakeFetch();
  const out = await searchStockPhotos({ sku: "ZARD-1", title: "Base Set 2 Charizard 4/130", condition: "New" }, { fetchImpl });
  assert.equal(out.ok, false);
  assert.equal(out.blocked, true);
  assert.equal(JSON.stringify(out).includes("Charizard"), false, "blocked item is never named in the output");
  assert.equal(calls.length, 0);
});

test("search: barcode enriches words via the existing catalog lookup; unlicensed catalog images are not offered", async () => {
  const item = { sku: "BC-1", title: "", condition: "New with tags", barcode: "012345678905" };
  const seenBarcodes = [];
  const catalogLookup = async (code) => {
    seenBarcodes.push(code);
    return { source: "Walmart", upc: code, brand: "CatalogBrand", title: "Catalog Shoe", imageUrl: "https://images.example.test/walmart.jpg" };
  };
  const { calls, fetchImpl } = fakeFetch();
  const out = await searchStockPhotos(item, { fetchImpl, catalogLookup });
  assert.deepEqual(seenBarcodes, ["012345678905"]);
  assert.equal(out.query, "CatalogBrand Catalog Shoe");
  assert.equal(out.candidates.some((c) => c.url.includes("walmart.jpg")), false, "retailer image with no stated reuse licence must not be offered");
  assert.ok(calls[0].url.includes("CatalogBrand"));
});

test("search: Open Food Facts catalog photo is offered as CC BY-SA; an explicit catalog licence is honoured", async () => {
  const off = await searchStockPhotos(
    { sku: "BC-2", title: "Olive Oil", condition: "New", upc: "8001234567890" },
    {
      fetchImpl: fakeFetch({ openverse: "down", wikimedia: "down" }).fetchImpl,
      catalogLookup: async () => ({ source: "OpenFoodFacts", upc: "8001234567890", brand: "Oliva", title: "Oliva Olive Oil 1L", imageUrl: "https://images.example.test/off-olive.jpg" }),
    }
  );
  assert.equal(off.ok, true);
  assert.equal(off.candidates.length, 1);
  assert.match(off.candidates[0].licence, /CC BY-SA/);
  assert.match(off.candidates[0].source, /Open Food Facts/);
  assert.equal(off.candidates[0].pageUrl, "https://world.openfoodfacts.org/product/8001234567890");

  const licensed = await searchStockPhotos(
    { sku: "BC-3", title: "Trail Mix", condition: "New", barcode: "111" },
    {
      fetchImpl: fakeFetch({ openverse: "down", wikimedia: "down" }).fetchImpl,
      catalogLookup: async () => ({ source: "FixtureCatalog", title: "Trail Mix", imageUrl: "https://images.example.test/cat.jpg", licence: "Free to use with credit (fixture licence)" }),
    }
  );
  assert.equal(licensed.candidates.length, 1);
  assert.match(licensed.candidates[0].licence, /fixture licence/);
});

test("search: one source down still returns the other's photos; both down is a plain failure", async () => {
  const partial = await searchStockPhotos(NEW_ITEM, { fetchImpl: fakeFetch({ openverse: "down" }).fetchImpl });
  assert.equal(partial.ok, true);
  assert.ok(partial.candidates.length >= 1);
  assert.ok(partial.candidates.every((c) => c.source.startsWith("Wikimedia")));

  const down = await searchStockPhotos(NEW_ITEM, { fetchImpl: fakeFetch({ openverse: "down", wikimedia: "down" }).fetchImpl });
  assert.equal(down.ok, false);
  assert.match(down.error, /could not be reached just now/);
});

test("stockPhotoChanges: chosen photo becomes photo 1 and Josh's photos stay, in order, never removed", () => {
  const step = stockPhotoChanges(NEW_ITEM, "https://images.example.test/ov-by.jpg");
  assert.equal(step.ok, true);
  assert.deepEqual(step.changes.image_urls, [
    "https://images.example.test/ov-by.jpg",
    "https://img.example.test/own-tag.jpg",
    "https://img.example.test/own-condition.jpg",
  ]);
  assert.equal(step.changes.image_url, "https://images.example.test/ov-by.jpg");

  assert.match(stockPhotoChanges(NEW_ITEM, "https://img.example.test/own-tag.jpg").error, /already on this item/);
  const full = { image_urls: Array.from({ length: MAX_PHOTOS }, (_, i) => `https://img.example.test/p${i}.jpg`) };
  const refused = stockPhotoChanges(full, "https://images.example.test/new.jpg");
  assert.equal(refused.ok, false);
  assert.match(refused.error, /never removed/);
  assert.deepEqual(stockPhotoChanges({}, "https://images.example.test/new.jpg").changes.image_urls, ["https://images.example.test/new.jpg"]);
});

test("apply: photo 1 swaps in, own photos stay after it, source + licence stored with the photo", async () => {
  const updates = [];
  const findItem = async () => ({ ...NEW_ITEM });
  const updateItem = async (tenantId, sku, changes) => { updates.push(changes); return { ...NEW_ITEM, ...changes }; };
  const out = await applyStockPhoto({
    tenantId: "tenant-1", sku: "NEW-1",
    candidate: { url: "https://images.example.test/ov-by.jpg", source: "Openverse — photo by Fixture Photographer", licence: "Free to use with credit to the creator (CC BY 4.0)", licenceUrl: "https://creativecommons.org/licenses/by/4.0/", pageUrl: "https://openverse.example.test/photos/1", title: "Red sneaker product shot" },
    findItem, updateItem, now: NOW,
  });
  assert.equal(out.ok, true);
  assert.equal(out.provenanceStored, true);
  assert.deepEqual(out.item.image_urls, [
    "https://images.example.test/ov-by.jpg",
    "https://img.example.test/own-tag.jpg",
    "https://img.example.test/own-condition.jpg",
  ]);
  assert.equal(updates[0].approved_at, null, "changing photo 1 sends the item back for approval, like other photo changes");
  assert.equal(updates[0].photo_sources.length, 1);
  assert.equal(updates[0].photo_sources[0].source, "Openverse — photo by Fixture Photographer");
  assert.match(updates[0].photo_sources[0].licence, /CC BY 4\.0/);
  assert.equal(updates[0].photo_sources[0].chosenAt, new Date(NOW).toISOString());
});

test("apply: refuses used items, listed items, the blocked item, bad candidates, and a full photo set — saving nothing", async () => {
  const candidate = { url: "https://images.example.test/ov-by.jpg", source: "Openverse", licence: "Free to use with credit to the creator (CC BY 4.0)" };
  async function attempt(item, cand = candidate) {
    let called = 0;
    const out = await applyStockPhoto({
      tenantId: "t", sku: item.sku, candidate: cand,
      findItem: async () => item,
      updateItem: async () => { called += 1; return item; },
      now: NOW,
    });
    return { out, called };
  }

  const used = await attempt({ ...NEW_ITEM, condition: "Used" });
  assert.equal(used.out.ok, false);
  assert.match(used.out.error, /real photos of the actual item/);
  assert.equal(used.called, 0);

  const listed = await attempt({ ...NEW_ITEM, status: "active", ebay_listing_id: "123" });
  assert.equal(listed.out.ok, false);
  assert.match(listed.out.error, /selling site/);
  assert.equal(listed.called, 0);

  const blocked = await attempt({ sku: "Z-1", title: "Charizard 4/130 Base Set 2", condition: "New" });
  assert.equal(blocked.out.ok, false);
  assert.equal(JSON.stringify(blocked.out).includes("Charizard"), false);
  assert.equal(blocked.called, 0);

  const badUrl = await attempt(NEW_ITEM, { ...candidate, url: "http://images.example.test/ov-by.jpg" });
  assert.equal(badUrl.out.ok, false);
  assert.equal(badUrl.called, 0);

  const full = await attempt({ ...NEW_ITEM, image_urls: Array.from({ length: MAX_PHOTOS }, (_, i) => `https://img.example.test/p${i}.jpg`) });
  assert.equal(full.out.ok, false);
  assert.match(full.out.error, /never removed/);
  assert.equal(full.called, 0);
});

test("apply: before the photo_sources migration, the photo still applies and the note says so plainly", async () => {
  const item = { ...NEW_ITEM };
  delete item.photo_sources;
  const updates = [];
  const out = await applyStockPhoto({
    tenantId: "t", sku: "NEW-1",
    candidate: { url: "https://images.example.test/ov-by.jpg", source: "Openverse", licence: "Free to use with credit to the creator (CC BY 4.0)" },
    findItem: async () => item,
    updateItem: async (_t, _s, changes) => { updates.push(changes); return { ...item, ...changes }; },
    now: NOW,
  });
  assert.equal(out.ok, true);
  assert.equal(out.provenanceStored, false);
  assert.match(out.note, /licence note could not be saved yet/);
  assert.equal("photo_sources" in updates[0], false);
  assert.equal(out.item.image_urls[0], "https://images.example.test/ov-by.jpg");
});

const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const { loadTsModule } = require("./helpers/load-ts");
const tools = loadTsModule("lib/buddy/tools.ts");

function routeWith(stubs = {}) {
  const filename = path.resolve(__dirname, "../pages/api/stock/find-photo.js");
  const source = fs.readFileSync(filename, "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  const mod = new Module(filename, module);
  mod.filename = filename;
  mod.paths = Module._nodeModulePaths(path.dirname(filename));
  const originalRequire = mod.require.bind(mod);
  mod.require = (id) => Object.hasOwn(stubs, id) ? stubs[id] : originalRequire(id);
  mod._compile(compiled, filename);
  return mod.exports.default;
}

function fakeResponse() {
  return { code: null, body: null, headers: {}, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; }, setHeader(key, value) { this.headers[key] = value; return this; } };
}

const ROUTE_SESSION = "../../../lib/requireSession";
const ROUTE_INVENTORY = "../../../lib/supabaseInventory";
const ROUTE_FINDER = "../../../lib/stockPhotoFinder";
const ROUTE_ACTIONS = "../../../lib/stockActions";

test("route: search loads the real item and returns candidates without saving anything", async () => {
  const calls = [];
  const handler = routeWith({
    [ROUTE_SESSION]: { requireOwnerSession: async () => ({ tenantId: "tenant-1", userId: "u1" }) },
    [ROUTE_INVENTORY]: { getStockItem: async (t, sku) => { calls.push(["get", t, sku]); return { ...NEW_ITEM, sku }; } },
    [ROUTE_ACTIONS]: { SKU_RULE: /^[A-Za-z0-9._-]{1,80}$/ },
    [ROUTE_FINDER]: {
      searchStockPhotos: async (item) => { calls.push(["search", item.sku]); return { ok: true, eligible: true, query: "Acme Red Running Shoes", candidates: [{ url: "https://images.example.test/a.jpg", source: "Openverse", licence: "Free to use with credit to the creator (CC BY 4.0)" }] }; },
      applyStockPhoto: async () => { throw new Error("search must never apply"); },
    },
  });
  const res = fakeResponse();
  await handler({ method: "POST", body: { sku: "NEW-1" } }, res);
  assert.equal(res.code, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.candidates.length, 1);
  assert.deepEqual(calls, [["get", "tenant-1", "NEW-1"], ["search", "NEW-1"]]);

  const denied = fakeResponse();
  await handler({ method: "GET", body: {} }, denied);
  assert.equal(denied.code, 405);
});

test("route: use delegates the candidate to applyStockPhoto; bad sku and missing item are plain errors", async () => {
  const seen = [];
  const handler = routeWith({
    [ROUTE_SESSION]: { requireOwnerSession: async () => ({ tenantId: "tenant-1", userId: "u1" }) },
    [ROUTE_INVENTORY]: { getStockItem: async () => null },
    [ROUTE_ACTIONS]: { SKU_RULE: /^[A-Za-z0-9._-]{1,80}$/ },
    [ROUTE_FINDER]: {
      searchStockPhotos: async () => { throw new Error("unused"); },
      applyStockPhoto: async (opts) => { seen.push(opts); return { ok: true, item: { sku: opts.sku }, provenanceStored: true }; },
    },
  });

  let res = fakeResponse();
  await handler({ method: "POST", body: { sku: "NEW-1" } }, res);
  assert.equal(res.code, 404);

  res = fakeResponse();
  await handler({ method: "POST", body: { sku: "bad sku!" } }, res);
  assert.equal(res.code, 400);
  assert.match(res.body.error, /Choose an item/);

  res = fakeResponse();
  const candidate = { url: "https://images.example.test/a.jpg", source: "Openverse", licence: "Free to use with credit to the creator (CC BY 4.0)" };
  await handler({ method: "POST", body: { sku: "NEW-1", action: "use", candidate } }, res);
  assert.equal(res.code, 200);
  assert.equal(seen[0].tenantId, "tenant-1");
  assert.deepEqual(seen[0].candidate, candidate);
});

test("route: POST is owner-only (non-owner never reaches the finder)", async () => {
  let reached = false;
  const handler = routeWith({
    [ROUTE_SESSION]: { requireOwnerSession: async (req, res) => { res.status(403).json({ ok: false, error: "owner only" }); return null; } },
    [ROUTE_INVENTORY]: { getStockItem: async () => { reached = true; return NEW_ITEM; } },
    [ROUTE_ACTIONS]: { SKU_RULE: /^[A-Za-z0-9._-]{1,80}$/ },
    [ROUTE_FINDER]: { searchStockPhotos: async () => { reached = true; return {}; }, applyStockPhoto: async () => { reached = true; return {}; } },
  });
  const res = fakeResponse();
  await handler({ method: "POST", body: { sku: "NEW-1" } }, res);
  assert.equal(res.code, 403);
  assert.equal(reached, false);
});

test("Buddy stock_photo_finder: search lists candidates with licences; use only prepares a Confirm card", async () => {
  const deps = {
    searchStockPhotosForSku: async (sku) => {
      assert.equal(sku, "NEW-1");
      return {
        ok: true, eligible: true, query: "Acme Red Running Shoes",
        candidates: [
          { url: "https://images.example.test/a.jpg", thumbUrl: "https://images.example.test/a-thumb.jpg", title: "Red sneaker", source: "Openverse — photo by Fixture Photographer", licence: "Free to use with credit to the creator (CC BY 4.0)", licenceUrl: "https://creativecommons.org/licenses/by/4.0/", pageUrl: "https://openverse.example.test/photos/1" },
          { url: "https://images.example.test/b.jpg", title: "Sneaker side", source: "Wikimedia Commons", licence: "Free to use with credit to the creator, and share-alike (CC BY-SA 4.0)", licenceUrl: "", pageUrl: "https://upload.example.test/b.jpg" },
        ],
      };
    },
  };

  const search = await tools.runTool("stock_photo_finder", { sku: "NEW-1", action: "search" }, deps);
  assert.equal(search.result.ok, true);
  assert.equal(search.result.candidates.length, 2);
  assert.equal(search.result.candidates[0].index, 0);
  assert.match(search.result.candidates[0].licence, /CC BY/);
  assert.equal(search.action, undefined, "search alone must never propose a change");

  const use = await tools.runTool("stock_photo_finder", { sku: "NEW-1", action: "use", index: 1 }, deps);
  assert.equal(use.action?.type, "stock_photo_use");
  assert.equal(use.action?.sku, "NEW-1");
  assert.match(use.action?.summary, /Wikimedia Commons/);
  assert.match(use.action?.summary, /never removed/);
  assert.match(use.result.note, /Nothing changes until Josh taps Confirm/);

  const badIndex = await tools.runTool("stock_photo_finder", { sku: "NEW-1", action: "use", index: 9 }, deps);
  assert.match(badIndex.result.error, /does not exist/);
  assert.equal(badIndex.action, undefined);

  const noSku = await tools.runTool("stock_photo_finder", { action: "search" }, deps);
  assert.match(noSku.result.error, /exact SKU/);
});

test("Buddy stock_photo_finder: used items get the warning and no candidates; blocked items stay unnamed", async () => {
  const used = await tools.runTool(
    "stock_photo_finder",
    { sku: "USED-1", action: "search" },
    { searchStockPhotosForSku: async () => ({ ok: true, eligible: false, warning: USED_WARNING, candidates: [] }) }
  );
  assert.equal(used.result.eligible, false);
  assert.match(used.result.warning, /real photos of the actual item/);
  assert.equal(used.result.candidates.length, 0);

  const blocked = await tools.runTool(
    "stock_photo_finder",
    { sku: "Z-1", action: "use", index: 0 },
    { searchStockPhotosForSku: async () => ({ ok: false, blocked: true, error: "This item can't be given a stock photo." }) }
  );
  assert.match(blocked.result.error, /can't be given a stock photo/);
  assert.equal(blocked.action, undefined);
});

test("confirm: stock_photo_use re-checks with a fresh server-side search and applies owner-only", () => {
  const source = fs.readFileSync(path.resolve(__dirname, "../pages/api/buddy/confirm.ts"), "utf8");
  const branchStart = source.indexOf("stock_photo_use");
  assert.ok(branchStart > 0);
  const branch = source.slice(branchStart, branchStart + 2600);
  assert.match(branch, /requireOwnerSession/);
  assert.match(branch, /searchStockPhotos\(item\)/);
  assert.match(branch, /applyStockPhoto/);
  assert.match(branch, /eligible === false/);
  assert.ok(tools.BUDDY_TOOL_NAMES.includes("stock_photo_finder"));
  assert.deepEqual(tools.BUDDY_TOOL_ROUTES.stock_photo_finder, ["/api/stock/find-photo"]);
});

test("stock page: New-only button, used warning, and tap-to-use picker are wired to the finder route", () => {
  const page = fs.readFileSync(path.resolve(__dirname, "../pages/stock.js"), "utf8");
  const buttonGate = page.indexOf("Find stock photo");
  assert.ok(buttonGate > 0);
  const window = page.slice(Math.max(0, buttonGate - 600), buttonGate + 400);
  assert.match(window, /new with tags/);
  assert.match(window, /onFindPhoto\(item\)/, "the button opens the finder dialog");
  assert.match(page, /className="st-finder-warn">Used items need real photos of the actual item/);
  assert.match(page, /\/api\/stock\/find-photo/);
  assert.match(page, /action: "use"/);
  assert.match(page, /photo 1/);
  assert.match(page, /{c\.source}/);
  assert.match(page, /{c\.licence}/);
  assert.match(page, /never removed/);
  assert.doesNotMatch(page, /autoStock|stockPhotoChanges/);
});
