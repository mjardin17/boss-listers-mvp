"use strict";
// scripts/test-lots-preview.js
// Lots Step 2: dry-run preview through the existing ebayGroupListing dryRun path,
// shown as a plain-words Facebook-style card in /command. Nothing is posted, listed
// or synced; posting stays behind PUBLISH_LIVE + Josh's Approve.

process.env.LOTS_FILE = require("node:path").join(require("node:fs").mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "bl-lot-preview-")), "lots.json");

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadTsModule } = require("./helpers/load-ts");
const groupListing = require("../lib/channels/ebayGroupListing");
const lotsPreview = require("../lib/lotsPreview");
const lots = require("../lib/lots");
const tools = loadTsModule("lib/buddy/tools.ts");
const turnData = require("../lib/buddy/turnData");

const TENANT = "tenant-lot-preview-test";
const INVENTORY = [
  { sku: "CAR-1", title: "2024 Mainline '65 Mustang", price: 9, quantity: 2, status: "active", condition: "used", image_url: "https://cdn.example/car1.jpg", image_urls: ["https://cdn.example/car1-box.jpg"] },
  { sku: "CAR-2", title: "2024 Mainline '67 Camaro", price: 9, quantity: 3, status: "active", condition: "used", image_url: "https://cdn.example/car2.jpg", image_urls: [] },
];
const membersBySku = new Map(INVENTORY.map((p) => [p.sku, p]));
const GROUP_PHOTO = "https://cdn.example/group-two-cars.jpg";
const LAP = { title: "Lot of 2 muscle cars", price: 18, memberSkus: ["CAR-1", "CAR-2"], groupPhotoUrl: GROUP_PHOTO };

function makeLot() {
  const out = lots.createLot(TENANT, LAP);
  assert.equal(out.ok, true);
  return out.lot;
}

test("ebayGroupListing: lot group_photo leads the listing photo order; member photos follow in member order", () => {
  const { ok, errors, normalized } = groupListing.validateGroup({
    mode: "lot",
    title: "Lot of 2 muscle cars",
    description: "Both cars, one price.",
    condition: "used",
    category_id: "183048",
    lot_price: 18,
    group_photo: GROUP_PHOTO,
    items: INVENTORY.map((p) => ({ sku: p.sku, title: p.title, quantity: p.quantity, price: p.price, image_urls: [p.image_url, ...p.image_urls] })),
  });
  assert.deepEqual(errors, []);
  assert.ok(ok);
  assert.equal(normalized.group_photo, GROUP_PHOTO);
  const xml = groupListing.buildItemXml(normalized, {}, {});
  const gallery = [...xml.matchAll(/<PictureURL>([^<]+)<\/PictureURL>/g)].map((m) => m[1]);
  assert.deepEqual(gallery, [GROUP_PHOTO, "https://cdn.example/car1.jpg", "https://cdn.example/car1-box.jpg", "https://cdn.example/car2.jpg"]);
  assert.match(xml, /<GalleryURL>https:\/\/cdn\.example\/group-two-cars\.jpg<\/GalleryURL>/);
  // bad group photo refused
  const bad = groupListing.validateGroup({ mode: "lot", title: "t", description: "d", condition: "used", category_id: "1", lot_price: 18, group_photo: "ftp://nope", items: INVENTORY.map((p) => ({ sku: p.sku, title: p.title, quantity: p.quantity, image_url: p.image_url })) });
  assert.equal(bad.ok, false);
  assert.match(bad.errors.join(" "), /group photo/);
});

test("dryRunLot: real validator + real preview, plan carries group-first photo order, no network", () => {
  const lot = makeLot();
  const out = lotsPreview.dryRunLot({ lot, membersBySku, categoryId: "183048" });
  assert.equal(out.ok, true);
  assert.equal(out.lot.price, 18);
  assert.equal(out.lot.quantity, 2); // scarcest member
  assert.equal(out.photoOrder[0].role, "group");
  assert.equal(out.photoOrder[0].url, GROUP_PHOTO);
  assert.deepEqual(out.photoOrder.slice(1).map((p) => [p.from, p.url]), [
    ["CAR-1", "https://cdn.example/car1.jpg"],
    ["CAR-1", "https://cdn.example/car1-box.jpg"],
    ["CAR-2", "https://cdn.example/car2.jpg"],
  ]);
  assert.equal(out.readyForLive, false); // no business policies supplied
  assert.deepEqual(out.missing, ["policies.fulfillment_policy_id", "policies.payment_policy_id", "policies.return_policy_id"]);
  assert.equal(out.conditionUsed, "used"); // all members used
  assert.match(out.descriptionUsed, /CAR-1|65 Mustang/);
});

test("dryRunLot: missing category and condition surface as plain errors, never as guesses", () => {
  const lot = makeLot();
  const out = lotsPreview.dryRunLot({ lot, membersBySku, condition: "", categoryId: "" });
  // members share "used" so condition is fine; category is the missing piece
  assert.equal(out.ok, false);
  assert.match(out.errors.join(" "), /category is required/);
  const noCond = lotsPreview.dryRunLot({ lot, membersBySku: new Map(INVENTORY.map((p) => [p.sku, { ...p, condition: p.sku === "CAR-1" ? "used" : "new" }])), categoryId: "183048" });
  assert.equal(noCond.ok, false);
  assert.match(noCond.errors.join(" "), /condition/i);
});

test("lot_preview tool: returns the plain-words plan; unknown lot -> error; blocked member refused", async () => {
  const lot = makeLot();
  const deps = { ...{ listProducts: async () => INVENTORY, listOrders: async () => [] }, getLot: async ({ lotId }) => lots.getLot(TENANT, lotId) };
  const ok = await tools.runTool("lot_preview", { lotId: lot.id, categoryId: "183048" }, deps);
  assert.equal(ok.result.ok, true);
  assert.equal(ok.result.photoOrder[0].role, "group");
  assert.equal(ok.result.readyForLive, false);
  assert.equal(ok.action, undefined); // read-only — no Confirm card, no post
  const unknown = await tools.runTool("lot_preview", { lotId: "lot-nope", categoryId: "183048" }, { ...deps, getLot: async () => null });
  assert.match(unknown.result.error, /can't find that lot/i);
  const blockedLot = { ...lot, title: "Base Set 2 Charizard 4/130 lot" };
  const blocked = await tools.runTool("lot_preview", { lotId: blockedLot.id, categoryId: "183048" }, { ...deps, getLot: async () => blockedLot });
  assert.equal(blocked.result.ok, false);
  assert.match(blocked.result.errors.join(" "), /Charizard|4\/130|can't be listed/i);
  const notFound = await tools.runTool("lot_preview", { lotId: lot.id }, { ...deps, listProducts: async () => INVENTORY.filter((p) => p.sku !== "CAR-2") });
  assert.match(notFound.result.error, /CAR-2/);
});

test("turnData: lot_preview renders plain lines with the group photo first", () => {
  const lot = makeLot();
  const out = lotsPreview.dryRunLot({ lot, membersBySku, categoryId: "183048" });
  const lines = turnData.plainData("lot_preview", { ...out, ok: true, description: out.descriptionUsed, condition: out.conditionUsed, categoryId: "183048" });
  assert.match(lines, /\$18\.00 for everything/);
  assert.match(lines, /GROUP photo — https:\/\/cdn\.example\/group-two-cars\.jpg/);
  assert.match(lines, /1\. GROUP photo/);
  assert.match(lines, /2\. CAR-1/);
  assert.match(lines, /Not ready to post yet/);
  assert.match(lines, /Dry run only/);
  assert.equal(turnData.checkedLabel("lot_preview", {}, out), "your lot drafts");
});

test("routes: preview route is session-scoped, dry-run only, never posts; list route is GET-only", () => {
  const preview = fs.readFileSync(path.join(process.cwd(), "pages/api/lots/preview.js"), "utf8");
  assert.match(preview, /dryRunLot/);
  assert.match(preview, /getStockItem\(session\.tenantId, sku\)/);
  assert.doesNotMatch(preview, /PUBLISH_LIVE|tradingRequest|createGroupListing|AddFixedPriceItem|dryRun:\s*false/);
  assert.doesNotMatch(preview, /payloads|add_fixed_price_item/);
  assert.match(preview, /requireSession/);
  const list = fs.readFileSync(path.join(process.cwd(), "pages/api/lots/index.js"), "utf8");
  assert.match(list, /req\.method !== "GET"/);
  assert.match(list, /requireSession/);
});

test("/command: Lots section renders the Facebook-style card with NO post button", () => {
  const page = fs.readFileSync(path.join(process.cwd(), "pages/command.js"), "utf8");
  assert.match(page, /LotsPanel/);
  assert.match(page, /title="Lots"/);
  const card = fs.readFileSync(path.join(process.cwd(), "components/LotPreviewCard.js"), "utf8");
  assert.match(card, /Marketplace preview/);
  assert.match(card, /group photo first/i);
  assert.doesNotMatch(card, /<button/);
  assert.doesNotMatch(card, /fetch\(|authedFetch|postListing|onPost=|AddFixedPriceItem/);
  const panel = fs.readFileSync(path.join(process.cwd(), "components/LotsPanel.js"), "utf8");
  assert.match(panel, /\/api\/lots\/preview/);
  assert.match(panel, /Preview \(dry run\)/);
});
