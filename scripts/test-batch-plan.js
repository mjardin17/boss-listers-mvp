const test = require("node:test");
const assert = require("node:assert/strict");
const { loadTsModule } = require("./helpers/load-ts");

const plan = loadTsModule("lib/intake/batchPlan.ts");

test("photo groups follow the count Josh set, up to eBay's 24", () => {
  assert.equal(plan.EBAY_PHOTO_LIMIT, 24);
  assert.equal(plan.clampPhotoCount(99), 24);
  assert.equal(plan.clampPhotoCount(0, 6), 6);
  const planned = plan.planPhotoGroups(48, 5);
  assert.equal(planned.groups, 10);
  assert.equal(planned.leftover, 3);
  assert.match(planned.warning, /Last item has 3 photos/);
  assert.equal(plan.planPhotoGroups(10, 5).warning, "");
  assert.deepEqual(plan.chunkPhotoUrls(["a", "b", "c", "d", "e"], 2), [["a", "b"], ["c", "d"], ["e"]]);
});

test("one shared picture is a multi-item listing, separate pictures are a variation", () => {
  const shared = plan.suggestListingShape({ quantityInPhotos: 3, samePicture: true, batchGroups: 1 });
  assert.equal(shared.shape, "multi");
  const separate = plan.suggestListingShape({ quantityInPhotos: 1, samePicture: false, batchGroups: 10 });
  assert.equal(separate.shape, "variation");
  assert.equal(plan.suggestListingShape({ quantityInPhotos: 1, batchGroups: 1 }).shape, "single");
  assert.equal(plan.cleanDisposition("live", "inventory"), "inventory");
  assert.equal(plan.cleanDisposition("live", "pokemon"), "live");
  assert.equal(plan.cleanMode("nope"), "listing");
});

test("the group price is the single price times the count, and is labeled as calculated", () => {
  const group = plan.groupPriceFromUnit(1.74, 3, "one eBay asking price");
  assert.equal(group.suggested, 5.22);
  assert.equal(group.basis, "calculated");
  assert.match(group.note, /not a separate sold/);
  assert.equal(plan.groupPriceFromUnit(null, 3).suggested, null);
  assert.equal(plan.groupPriceFromUnit(4, 1).suggested, null);
});

test("different items are summed, and a missing price makes the total partial", () => {
  const mixed = plan.groupPriceFromPieces([
    { name: "Blue mug", count: 1, amount: 4, note: "asking" },
    { name: "Red lamp", count: 1, amount: 10, note: "asking" },
    { name: "Toy car", count: 1, amount: null, note: "No real listed prices found." },
  ]);
  assert.equal(mixed.repeated, false);
  assert.equal(mixed.basis, "partial");
  assert.equal(mixed.partial, true);
  assert.equal(mixed.suggested, 14);
  assert.notEqual(mixed.suggested, 12);
  assert.match(mixed.note, /Partial total/);
  assert.match(mixed.note, /Toy car/);
  assert.match(mixed.note, /not one price times/);
  const car = mixed.pieces.find((piece) => piece.name === "Toy car");
  assert.equal(car.amount, null);
  assert.equal(car.line, null);
  assert.match(car.note, /None was guessed/);

  const copies = plan.groupPriceFromPieces([
    { name: "Blue mug", count: 2, amount: 5 },
    { name: "Red lamp", count: 1, amount: 8 },
  ]);
  assert.equal(copies.suggested, 18);
  assert.equal(copies.basis, "calculated");
  assert.notEqual(copies.suggested, 15);

  const same = plan.groupPriceFromPieces([{ name: "Blue mug", count: 3, amount: 1.74 }]);
  assert.equal(same.repeated, true);
  assert.equal(same.suggested, 5.22);
  assert.match(same.note, /not a separate sold/);

  const unnamed = plan.groupPriceFromPieces([{ name: "Kyogre", count: 1, amount: 4 }], { unidentified: 2 });
  assert.equal(unnamed.basis, "partial");
  assert.equal(unnamed.suggested, 4);
  assert.notEqual(unnamed.suggested, 12);
  assert.match(unnamed.note, /not identified/);
});

test("same names count as repeats, different names do not", () => {
  const merged = plan.cleanPieces([
    { name: "Blue mug", count: 1 },
    { name: "blue mug", count: 2 },
    { name: "Red lamp", count: 1 },
  ]);
  assert.equal(merged.length, 2);
  assert.equal(merged.find((piece) => piece.name === "Blue mug").count, 3);
  assert.equal(plan.piecesAreRepeats([{ name: "Blue mug", count: 3 }]), true);
  assert.equal(plan.piecesAreRepeats(merged), false);
});

test("a partial group total is not saved as the listing price", () => {
  const partial = { listingShape: "multi", quantity: 3, groupPrice: { suggested: 14, basis: "partial" }, price: { suggested: null }, draft: { title: "Lot", description: "Three things." } };
  assert.equal(plan.listingPrice(partial), 0);
  const full = { ...partial, groupPrice: { suggested: 22, basis: "calculated" } };
  assert.equal(plan.listingPrice(full), 22);
});

test("edits keep Josh's title and reject a bad price", () => {
  const bad = plan.cleanEdits({ title: "  Lamp  ", price: -1, condition: "used" });
  assert.equal(bad.ok, false);
  const good = plan.cleanEdits({ title: "  Blue lamp ", description: "Small.", price: "12.5", quantity: 2, condition: "used", features: ["brass"] });
  assert.equal(good.ok, true);
  assert.equal(good.edits.price, 12.5);
  const draft = plan.overlayEdits({ title: "Buddy title", description: "Old" }, good.edits);
  assert.equal(draft.title, "Blue lamp");
  assert.equal(draft.description, "Small.");
});

test("a pile of named items becomes one variation draft", () => {
  const photos = ["https://x.supabase.co/a.jpg", "https://x.supabase.co/b.jpg"];
  const items = [1, 2].map((n) => ({
    id: `0000000${n}-aaaa-bbbb-cccc-ddddeeeeffff`,
    batchId: "batch-jeans1",
    status: "needs_ok",
    photos,
    draft: { title: n === 1 ? "Jeans" : "Jeans", description: `Pair ${n}`, condition: "used", category: "clothing" },
    price: { suggested: 20 + n },
  }));
  items[1].draft.title = "Jeans";
  const built = plan.buildVariationDraft(items);
  assert.equal(built.ok, true);
  assert.equal(built.draft.variations.length, 2);
  assert.notEqual(built.draft.variations[0].name, built.draft.variations[1].name);
  assert.equal(built.draft.variations[0].image_urls.length, 2);
  assert.equal(built.draft.variations[0].price, 21);
  assert.equal(plan.buildVariationDraft([items[0]]).ok, false);
  const hints = plan.repeatedTitleHints([
    { id: "a", batchId: "batch-jeans1", draft: { title: "Blue jeans" }, status: "needs_ok" },
    { id: "b", batchId: "batch-jeans1", draft: { title: "blue jeans" }, status: "needs_ok" },
  ]);
  assert.equal(hints.length, 1);
});

test("a multi-item listing saves the group total and the lot quantity", () => {
  const item = {
    listingShape: "multi",
    quantity: 3,
    groupPrice: { suggested: 90 },
    price: { suggested: 30 },
    draft: { title: "Mugs", description: "Three mugs." },
  };
  assert.equal(plan.listingPrice(item), 90);
  assert.equal(plan.listingQuantity(item), 3);
  assert.match(plan.listingDescription(item), /^Lot of 3\./);
  assert.equal(plan.listingPrice({ ...item, edits: { price: 12 } }), 12);
});
