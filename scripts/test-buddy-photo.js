const test = require("node:test");
const assert = require("node:assert/strict");
const { readPhoto } = require("../lib/buddy/photo.js");

const gemini = (obj) => ({ ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] } }] }) });

test("a photo that is not a card comes back as an item draft with no invented price", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    // First call is the card reader: no card found. Next is the item reader.
    return calls === 1 ? gemini({ candidates: [] }) : gemini({ title: "Nike Hoodie Black L", brand: "Nike", category: "Clothing", condition: "Used", description: "Black hoodie." });
  };
  const r = await readPhoto({ bytes: Buffer.from([1, 2, 3]), mime: "image/jpeg", env: { GEMINI_API_KEY: "k" }, fetchImpl });
  assert.equal(r.kind, "item");
  assert.equal(r.draft.title, "Nike Hoodie Black L");
  assert.equal(r.draft.price, 0);
});

test("no reader key gives a clear error instead of a fake answer", async () => {
  const r = await readPhoto({ bytes: Buffer.from([1]), mime: "image/jpeg", env: {} });
  assert.equal(r.ok, false);
});

const { suggestVariation, editVariation, toDraftBody } = require("../lib/buddy/variation.js");

test("a stack of photos becomes one variation draft with one option per photo and no invented price", async () => {
  const fetchImpl = async () => gemini({ title: "Gildan Tee", condition: "New", options: [{ name: "Blue / M", color: "Blue", size: "M", price: 99 }] });
  const r = await suggestVariation({ photos: [{ bytes: Buffer.from([1]), mime: "image/jpeg" }, { bytes: Buffer.from([2]), mime: "image/jpeg" }], env: { GEMINI_API_KEY: "k" }, fetchImpl });
  assert.equal(r.ok, true);
  assert.equal(r.draft.options.length, 2);
  assert.equal(r.draft.options[0].name, "Blue / M");
  assert.equal(r.draft.options[1].name, "Option 2");
  assert.equal(r.draft.options[1].quantity, 1);
});

test("one photo is not enough for a variation listing", async () => {
  const r = await suggestVariation({ photos: [{ bytes: Buffer.from([1]), mime: "image/jpeg" }], env: { GEMINI_API_KEY: "k" } });
  assert.equal(r.ok, false);
});

test("a chat edit keeps the option count and the draft body maps photos to options", async () => {
  const before = { title: "Tee", options: [{ name: "A" }, { name: "B" }] };
  const fetchImpl = async () => gemini({ title: "Tee", options: [{ name: "A" }, { name: "Red", color: "Red", quantity: 3, price: 15 }, { name: "Extra" }] });
  const r = await editVariation({ draft: before, instruction: "option 2 is Red, 3 at $15", env: { GEMINI_API_KEY: "k" }, fetchImpl });
  assert.equal(r.draft.options.length, 2);
  assert.equal(r.draft.options[1].price, 15);
  const body = toDraftBody(r.draft, ["https://x/a.jpg", "https://x/b.jpg"]);
  assert.deepEqual(body.variations[1].image_urls, ["https://x/b.jpg"]);
  assert.equal(body.variations[1].attributes.color, "Red");
});
