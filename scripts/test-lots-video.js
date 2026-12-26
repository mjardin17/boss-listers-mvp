"use strict";
// scripts/test-lots-video.js
// Lots Step 3: a lot commercial video draft via lib/videoDraft.js carrying
//   { title, main_photo, items: [{ title, photo }], price }
// for the AI Orchestra lot commercial maker (group photo 2s -> each item 2s -> 2s closing).
// Shows on /video-drafts with the channel dropdown. NO draft is made when the lot has
// no group photo or fewer than 2 member photos — the refusal says so in plain words.

process.env.LOTS_FILE = require("node:path").join(require("node:fs").mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "bl-lot-video-")), "lots.json");
process.env.DATA_DIR = require("node:fs").mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "bl-lot-vdata-"));

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadTsModule } = require("./helpers/load-ts");
const { buildLotCommercialProps } = require("../lib/lotCommercial");
const lots = require("../lib/lots");
const tools = loadTsModule("lib/buddy/tools.ts");

const TENANT = "tenant-lot-video-test";
const INVENTORY = [
  { sku: "CAR-1", title: "'65 Mustang", price: 9, quantity: 2, status: "active", condition: "used", image_url: "https://cdn.example/c1.jpg", image_urls: ["https://cdn.example/c1-box.jpg"] },
  { sku: "CAR-2", title: "'67 Camaro", price: 9, quantity: 3, status: "active", condition: "used", image_url: "https://cdn.example/c2.jpg", image_urls: [] },
];
const GROUP_PHOTO = "https://cdn.example/group.jpg";
const LAP = { title: "Lot of 2 muscle cars", price: 18, memberSkus: ["CAR-1", "CAR-2"], groupPhotoUrl: GROUP_PHOTO };

function makeLot(overrides = {}) {
  const out = lots.createLot(TENANT, { ...LAP, ...overrides });
  assert.equal(out.ok, true);
  return out.lot;
}

const inventoryDeps = { listProducts: async () => INVENTORY, listOrders: async () => [] };

test("buildLotCommercialProps: exact payload shape, 2s main + 2s per item + 2s closing", () => {
  const props = buildLotCommercialProps({
    title: "Lot of 2 muscle cars",
    mainPhoto: GROUP_PHOTO,
    price: 18,
    items: [
      { title: "'65 Mustang", photo: "https://cdn.example/c1.jpg" },
      { title: "'67 Camaro", photo: "https://cdn.example/c2.jpg" },
    ],
  });
  assert.equal(props.title, "Lot of 2 muscle cars");
  assert.equal(props.main_photo, GROUP_PHOTO);
  assert.deepEqual(props.items, [
    { title: "'65 Mustang", photo: "https://cdn.example/c1.jpg" },
    { title: "'67 Camaro", photo: "https://cdn.example/c2.jpg" },
  ]);
  assert.equal(props.price, 18);
  assert.deepEqual(props.segments.map((s) => s.role), ["main", "item", "item", "closing"]);
  assert.equal(props.totalSeconds, 8);
  assert.equal(props.closingCard, true);
  // guards
  assert.throws(() => buildLotCommercialProps({ title: "x", mainPhoto: "http://not-https.example/g.jpg", price: 18, items: [{ title: "a", photo: "https://x/a.jpg" }] }), /https/);
  assert.throws(() => buildLotCommercialProps({ title: "x", mainPhoto: GROUP_PHOTO, price: 0, items: [{ title: "a", photo: "https://x/a.jpg" }] }), /price/);
  assert.throws(() => buildLotCommercialProps({ title: "x", mainPhoto: GROUP_PHOTO, price: 1, items: [] }), /at least one/);
  assert.throws(() => buildLotCommercialProps({ title: "x", mainPhoto: GROUP_PHOTO, price: 1, items: [{ title: "a", photo: "http://x/a.jpg" }] }), /https/);
  assert.throws(() => buildLotCommercialProps({ title: "Base Set 2 Charizard 4/130", mainPhoto: GROUP_PHOTO, price: 1, items: [{ title: "a", photo: "https://x/a.jpg" }] }), /can't be listed/);
});

test("lot_video_draft: refuses plainly when the group photo is missing; creates nothing", async () => {
  const lot = makeLot({ groupPhotoUrl: null });
  let created = 0;
  const deps = { ...inventoryDeps, getLot: async () => lots.getLot(TENANT, lot.id), createVideoDraft: async () => { created += 1; return {}; } };
  const r = await tools.runTool("lot_video_draft", { lotId: lot.id }, deps);
  assert.match(r.result.error, /no group photo/i);
  assert.match(r.result.error, /nothing was created/i);
  assert.equal(created, 0);
});

test("lot_video_draft: refuses plainly when there are fewer than 2 member photos; creates nothing", async () => {
  const lot = makeLot({ title: "Photoless lot" });
  const noPhotos = [
    { ...INVENTORY[0], image_url: null, image_urls: [] },
    { ...INVENTORY[1], image_url: null, image_urls: [] },
  ];
  let created = 0;
  const deps = { ...inventoryDeps, listProducts: async () => noPhotos, getLot: async () => lots.getLot(TENANT, lot.id), createVideoDraft: async () => { created += 1; return {}; } };
  const r = await tools.runTool("lot_video_draft", { lotId: lot.id }, deps);
  assert.match(r.result.error, /fewer than 2|at least 2 photos/i);
  assert.match(r.result.error, /nothing was created/i);
  assert.equal(created, 0);
});

test("lot_video_draft: every member needs a photo; creates nothing until then", async () => {
  const lot = makeLot({ title: "Half-photo lot" });
  const half = [INVENTORY[0], { ...INVENTORY[1], image_url: null, image_urls: [] }];
  let created = 0;
  const deps = { ...inventoryDeps, listProducts: async () => half, getLot: async () => lots.getLot(TENANT, lot.id), createVideoDraft: async () => { created += 1; return {}; } };
  const r = await tools.runTool("lot_video_draft", { lotId: lot.id }, deps);
  assert.match(r.result.error, /CAR-2/);
  assert.equal(created, 0);
});

test("lot_video_draft: happy path — item photos from real stock, exact lotCommercial payload, draft-only", async () => {
  const lot = makeLot({ title: "Happy path lot" });
  const captured = [];
  const deps = {
    ...inventoryDeps,
    getLot: async () => lots.getLot(TENANT, lot.id),
    createVideoDraft: async (input) => {
      captured.push(input);
      return { id: "draft-123", title: input.lotCommercial.title, status: "drafting", format: "short", channel: null, youtubeChannelId: input.youtubeChannelId || null, scheduledFor: input.scheduledFor || null, lotCommercial: { totalSeconds: 8, mainSeconds: 2, itemSeconds: 2 } };
    },
  };
  const r = await tools.runTool("lot_video_draft", { lotId: lot.id, youtubeChannelId: "UC-test-channel", scheduledFor: "2026-12-31" }, deps);
  assert.equal(r.result.ok, true);
  assert.equal(captured.length, 1);
  const input = captured[0];
  assert.equal(input.format, "short");
  assert.equal(input.youtubeChannelId, "UC-test-channel");
  assert.equal(input.scheduledFor, "2026-12-31");
  assert.deepEqual(Object.keys(input.lotCommercial).sort(), ["items", "mainPhoto", "price", "title"].sort());
  assert.equal(input.lotCommercial.mainPhoto, GROUP_PHOTO);
  assert.equal(input.lotCommercial.price, 18);
  assert.deepEqual(input.lotCommercial.items, [
    { title: "'65 Mustang", photo: "https://cdn.example/c1.jpg" },
    { title: "'67 Camaro", photo: "https://cdn.example/c2.jpg" },
  ]);
  assert.equal(input.items.length, 2);
  assert.equal(input.items[0].imageUrl, "https://cdn.example/c1.jpg");
  assert.match(r.result.note, /8s total/);
  assert.match(r.result.note, /nothing was posted/i);
  assert.equal(r.action, undefined); // draft-only, no Confirm card needed (local draft)
});

test("lot_video_draft: blocked lot title refused; unknown lot refused; bad date refused", async () => {
  const lot = makeLot({ title: "Blocked Base Set 2 Charizard 4/130 lot" });
  let created = 0;
  const deps = { ...inventoryDeps, getLot: async () => lots.getLot(TENANT, lot.id), createVideoDraft: async () => { created += 1; return {}; } };
  assert.match((await tools.runTool("lot_video_draft", { lotId: lot.id }, deps)).result.error, /can't be listed/i);
  assert.equal(created, 0);
  assert.match((await tools.runTool("lot_video_draft", { lotId: "lot-nope" }, { ...deps, getLot: async () => null })).result.error, /can't find that lot/i);
  assert.match((await tools.runTool("lot_video_draft", { lotId: "lot-nope", scheduledFor: "31/12/2026" }, { ...deps, getLot: async () => makeLot({ title: "Date check lot" }) })).result.error, /scheduledFor|YYYY-MM-DD/);
});

test("createDraft integration: lot payload is written into the video draft and sidecar, draft-only", async () => {
  const { createDraft } = require("../lib/videoDraft");
  const lot = makeLot({ title: "Integration lot" });
  const draft = await createDraft({
    items: [
      { id: "CAR-1", sku: "CAR-1", title: "'65 Mustang", condition: "used", imageUrl: "https://cdn.example/c1.jpg", description: "" },
      { id: "CAR-2", sku: "CAR-2", title: "'67 Camaro", condition: "used", imageUrl: "https://cdn.example/c2.jpg", description: "" },
    ],
    channel: { id: "test-channel", name: "Test Channel", niche: "diecast", group: "Diecast", status: "connected" },
    format: "short",
    tenantId: TENANT,
    ownerUserId: "user-test",
    lotCommercial: { title: lot.title, mainPhoto: GROUP_PHOTO, price: 18, items: [
      { title: "'65 Mustang", photo: "https://cdn.example/c1.jpg" },
      { title: "'67 Camaro", photo: "https://cdn.example/c2.jpg" },
    ] },
  });
  assert.equal(draft.kind, "lot-commercial");
  assert.equal(draft.lotCommercial.title, "Integration lot");
  assert.equal(draft.lotCommercial.main_photo, GROUP_PHOTO);
  assert.equal(draft.lotCommercial.items.length, 2);
  assert.equal(draft.lotCommercial.price, 18);
  assert.equal(draft.lotCommercial.totalSeconds, 8);
  assert.equal(draft.lotCommercial.segments.map((s) => s.role).join(","), "main,item,item,closing");
  assert.equal(draft.thumbnailFrame, GROUP_PHOTO);
  assert.ok(fs.existsSync(draft.lotCommercial.propsPath));
  const sidecar = JSON.parse(fs.readFileSync(draft.lotCommercial.propsPath, "utf8"));
  assert.equal(sidecar.commercial.title, "Integration lot");
  assert.deepEqual(sidecar.commercial.items, draft.lotCommercial.items);
  assert.match(draft.description, /\$18\.00/);
  // persisted draft on disk carries the lot payload
  const draftFile = path.join(process.env.DATA_DIR, "videoDrafts", `${draft.id}.json`);
  const saved = JSON.parse(fs.readFileSync(draftFile, "utf8"));
  assert.equal(saved.kind, "lot-commercial");
  assert.equal(saved.lotCommercial.main_photo, GROUP_PHOTO);
});

test("/video-drafts + route: lotCommercial passes through and badges render; channel dropdown intact", () => {
  const route = fs.readFileSync(path.join(process.cwd(), "pages/api/video-drafts/index.js"), "utf8");
  assert.match(route, /lotCommercial: lotCommercial \|\| null/);
  const page = fs.readFileSync(path.join(process.cwd(), "app/video-drafts/page.tsx"), "utf8");
  assert.match(page, /lot-commercial/);
  assert.match(page, /Lot commercial/);
  assert.match(page, /aria-label="YouTube channel for this video"/); // channel dropdown still there
});
