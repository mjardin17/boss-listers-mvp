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
