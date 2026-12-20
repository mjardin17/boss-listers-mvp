const test = require("node:test");
const assert = require("node:assert/strict");
const { readPhoto } = require("../lib/buddy/photo.js");
const gemini = (obj) => ({ ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] } }] }) });

test("a photo that is not a card comes back as an item draft with no invented price", async () => {
  let calls = 0;
  const generateTextImpl = async (request) => {
    calls++;
    return { provider: "local", model: "fixture", text: JSON.stringify(request.prompt.includes("trading card") ? { candidates: [] } : { title: "Nike Hoodie Black L", brand: "Nike", category: "Clothing", condition: "Used", description: "Black hoodie." }) };
  };
  const r = await readPhoto({ bytes: Buffer.from([1, 2, 3]), mime: "image/jpeg", generateTextImpl });
  assert.equal(r.kind, "item"); assert.equal(r.draft.title, "Nike Hoodie Black L"); assert.equal(r.draft.price, 0);
});
test("no reader key gives a clear error instead of a fake answer", async () => { assert.equal((await readPhoto({ bytes: Buffer.from([1]), mime: "image/jpeg", env: {} })).ok, false); });

const { suggestVariation, editVariation, toDraftBody } = require("../lib/buddy/variation.js");
test("a stack is AI-grouped by physical item regardless of input order", async () => {
  const generateTextImpl = async (request) => request.images
    ? { provider: "gemini", text: JSON.stringify({ photos: [
      { index: 0, identity: "blue jeans A", size: "M", color: "Blue", condition: "Used", role: "back", blurry: false },
      { index: 1, identity: "black jeans B", size: "L", color: "Black", condition: "Used", role: "front", blurry: false },
      { index: 2, identity: "blue jeans A", size: "M", color: "Blue", condition: "Used", role: "front", blurry: false },
      { index: 3, identity: "black jeans B", size: "L", color: "Black", condition: "Used", role: "tag", blurry: false },
    ] }) }
    : { provider: "groq", text: JSON.stringify({ title: "Jeans", condition: "Used", groups: [
      { itemName: "Blue / M", size: "M", color: "Blue", condition: "Used", photoIndexes: [0, 2], mainPhotoIndex: 2, photos: [{ index: 0, role: "back" }, { index: 2, role: "front" }] },
      { itemName: "Black / L", size: "L", color: "Black", condition: "Used", photoIndexes: [1, 3], mainPhotoIndex: 1, photos: [{ index: 1, role: "front" }, { index: 3, role: "tag" }] },
    ] }) };
  const photos = [1, 2, 3, 4].map((x) => ({ bytes: Buffer.from([x]), mime: "image/jpeg" }));
  const r = await suggestVariation({ photos, generateTextImpl });
  assert.equal(r.ok, true); assert.equal(r.draft.options.length, 2); assert.equal(r.draft.options[0].name, "Blue / M"); assert.deepEqual(r.draft.options[0].photoIndexes, [0, 2]); assert.equal(r.draft.options[1].photoDetails[1].role, "tag");
});
test("50 photos go through bounded analysis chunks and group scattered shots semantically", async () => {
  let calls = 0;
  const generateTextImpl = async (request) => {
    calls += 1;
    if (request.images) {
      const indexes = [...request.prompt.matchAll(/Photo index (\d+):/g)].map((m) => Number(m[1]));
      return { provider: "gemini", text: JSON.stringify({ photos: indexes.map((index) => ({ index, identity: `pair ${Math.floor(index / 5)}`, size: String(Math.floor(index / 5)), color: "Blue", condition: "Used", role: index % 5 === 0 ? "front" : "detail", blurry: false })) }) };
    }
    const observations = JSON.parse(request.prompt.split("Photo observations:\n")[1]);
    const groups = Array.from({ length: 10 }, (_, i) => {
      const photoIndexes = observations.filter((p) => p.identity === `pair ${i}`).map((p) => p.index);
      return { itemName: `Blue / ${i}`, size: String(i), color: "Blue", condition: "Used", photoIndexes, mainPhotoIndex: photoIndexes[0], photos: photoIndexes.map((index) => ({ index, role: index % 5 === 0 ? "front" : "detail", blurry: false })) };
    });
    return { provider: "groq", text: JSON.stringify({ title: "Jeans", groups }) };
  };
  const photos = Array.from({ length: 50 }, (_, i) => ({ bytes: Buffer.from(`photo-${i}`), mime: "image/jpeg" }));
  const r = await suggestVariation({ photos, generateTextImpl });
  assert.equal(r.ok, true); assert.equal(calls, 8); assert.equal(r.draft.options.length, 10); assert.equal(r.draft.options[9].photoIndexes.length, 5); assert.equal(r.draft.options[0].mainPhotoIndex, 0);
});
test("one photo is not enough for a variation listing", async () => { assert.equal((await suggestVariation({ photos: [{ bytes: Buffer.from([1]), mime: "image/jpeg" }] })).ok, false); });
test("a chat edit keeps the option count and maps every photo for each option", async () => {
  const before = { title: "Tee", options: [{ name: "A" }, { name: "B" }] };
  const generateTextImpl = async (_request, options) => {
    assert.equal(options.allowPaid, false);
    assert.ok(options.hold("openai"));
    return { provider: "gemini", text: JSON.stringify({ title: "Tee", options: [{ name: "A" }, { name: "Red", color: "Red", quantity: 3, price: 15 }, { name: "Extra" }] }) };
  };
  const r = await editVariation({ draft: before, instruction: "option 2 is Red, 3 at $15", generateTextImpl });
  assert.equal(r.draft.options.length, 2); assert.equal(r.draft.options[1].price, 15);
  const body = toDraftBody(r.draft, [["https://x/a.jpg", "https://x/a2.jpg"], ["https://x/b.jpg"]]);
  assert.deepEqual(body.variations[1].image_urls, ["https://x/b.jpg"]); assert.equal(body.variations[1].attributes.color, "Red");
});
