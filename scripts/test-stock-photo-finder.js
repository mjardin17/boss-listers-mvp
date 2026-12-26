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
