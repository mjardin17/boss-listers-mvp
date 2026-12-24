"use strict";
// Photo Studio Step 5: the saved edited photo is what the eBay preview (and
// therefore the eBay post payload / stock row) receives for a Lounge draft,
// while the original photos are kept. Fake eBay reads; no network, no posts.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { loadTsModule } = require("./helpers/load-ts");

process.env.INTAKE_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "intake-step5-")), "items.json");

const store = loadTsModule("lib/intake/store.ts");
const { dryRunEbayDraft } = loadTsModule("lib/intake/ebayDraft.ts");

const RULES = {
  aspects: [{ name: "Brand", required: true, multi: false, listOnly: false, values: ["Hot Wheels"] }],
  conditions: [{ id: "3000", name: "Used", needs: [] }],
};
const POLICIES = {
  fulfillment_policy_id: "SHIP", payment_policy_id: "PAY", return_policy_id: "RET", merchant_location_key: "HOME",
  names: { shipping: "Flat $5", payment: "Pay", returns: "30 days" }, needs_weight: false,
  shipping_choice: { why: "only", options: [{ id: "SHIP", name: "Flat $5", by_weight: false }] },
};
function fakeEbayClient() {
  const known = {
    rules: async () => RULES,
    policies: async () => POLICIES,
  };
  return new Proxy(known, { get: (t, k) => { if (k in t) return t[k]; throw new Error(`eBay was asked for ${String(k)}`); } });
}

test("replaceItemPhoto swaps in the edited photo and keeps the first original snapshot", () => {
  const originals = ["https://x.supabase.co/original-a.jpg", "https://x.supabase.co/original-b.jpg"];
  const item = store.addItem("t-step5", [...originals]);
  assert.deepEqual(item.photos, originals);
  assert.equal(item.originalPhotos, undefined);

  const edited = store.replaceItemPhoto("t-step5", item.id, 0, "https://x.supabase.co/edited-a.jpg");
  assert.equal(edited.photos[0], "https://x.supabase.co/edited-a.jpg");
  assert.equal(edited.photos[1], originals[1]);
  assert.deepEqual(edited.originalPhotos, originals, "originals are kept");

  const again = store.replaceItemPhoto("t-step5", item.id, 1, "https://x.supabase.co/edited-b.jpg");
  assert.deepEqual(again.originalPhotos, originals, "later edits never overwrite the first snapshot");
  assert.deepEqual(again.photos, ["https://x.supabase.co/edited-a.jpg", "https://x.supabase.co/edited-b.jpg"]);

  assert.equal(store.replaceItemPhoto("t-step5", item.id, 9, "https://x.supabase.co/z.jpg"), null, "out-of-range index rejected");
  assert.equal(store.replaceItemPhoto("t-step5", item.id, 0, "http://bad.example/z.jpg"), null, "non-https rejected");
  assert.equal(store.replaceItemPhoto("t-step5", "missing-id", 0, "https://x.supabase.co/z.jpg"), null);
});

test("the eBay preview and post payload use the edited draft photos, never the originals", async (t) => {
  t.mock.method(global, "fetch", async (url) => { throw new Error(`unexpected call ${url}`); });
  const item = store.addItem("t-step5-preview", ["https://x.supabase.co/original-1.jpg"]);
  const edited = store.replaceItemPhoto("t-step5-preview", item.id, 0, "https://x.supabase.co/edited-1.jpg");
  const forPreview = {
    ...edited,
    stage: "review",
    status: "approved",
    draft: {
      title: "Red Line Camaro", description: "Red car.", condition: "used", category: "Diecast Cars",
      ebayCategoryId: "222", specifics: { Brand: "Hot Wheels" },
    },
    price: { suggested: 12.5, basis: "real-data", note: "" },
    sku: "IN-STEP5",
  };
  const out = await dryRunEbayDraft(forPreview, fakeEbayClient());
  assert.deepEqual(out.show.photos, ["https://x.supabase.co/edited-1.jpg"], "See what eBay will show uses the edited photo");
  assert.deepEqual(out.payload.inventory_item.product.imageUrls, ["https://x.supabase.co/edited-1.jpg"], "the eventual eBay post payload uses the edited photo");
  assert.ok(!JSON.stringify(out).includes("original-1"), "original URL never reaches eBay preview/payload");
  assert.deepEqual(forPreview.originalPhotos, ["https://x.supabase.co/original-1.jpg"], "…but the original is kept on the draft");
});

test("modal refreshes the eBay preview after a studio save (Step 5 wiring)", () => {
  const modal = fs.readFileSync(path.join(__dirname, "..", "components", "BatchIntake.js"), "utf8");
  assert.match(modal, /if \(preview\?\.\id === open\.\id\) await loadPreview\(open\.\id\)/);
  assert.match(modal, /if \(preview\?\.\id === current\.\id\) await loadPreview\(current\.\id\)/);
  const route = fs.readFileSync(path.join(__dirname, "..", "pages", "api", "intake", "index.ts"), "utf8");
  assert.match(route, /replaceItemPhoto/);
});
