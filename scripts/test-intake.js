const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { loadTsModule } = require("./helpers/load-ts");

process.env.INTAKE_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "intake-")), "items.json");

const store = loadTsModule("lib/intake/store.ts");
const pipeline = loadTsModule("lib/intake/pipeline.ts");
const router = loadTsModule("lib/assistant/providerRouter.ts");

const photos = ["https://x.supabase.co/a.jpg", "https://x.supabase.co/b.jpg"];

function deps(over = {}) {
  const calls = [];
  const ai = async (request) => {
    calls.push(request);
    if (request.images) return { provider: "gemini", model: "m", text: JSON.stringify({ title: "Blue Denim Jacket", brand: null, category: "clothing", condition: "used", confidence: 0.9, flaws: ["cracked box edge"], notes: "looks used" }) };
    return { provider: "gemini", model: "m", text: JSON.stringify({ title: "Blue Denim Jacket, Used", description: "Plain blue denim jacket.", features: ["denim"], tags: ["jacket"] }) };
  };
  return {
    calls, ai,
    fetchPhoto: async () => ({ mediaType: "image/jpeg", base64: "AAAA" }),
    priceLookup: async () => ({ median: 30, low: 20, high: 45, count: 8 }),
    saveDraft: async (tenant, item) => `IN-${item.id.slice(0, 4)}`,
    ...over,
  };
}

test("only https photo links are accepted, and no more than 24", () => {
  assert.equal(store.addItem("t1", ["http://bad.example/a.jpg", "javascript:alert(1)"]), null);
  const many = Array.from({ length: 30 }, (_, i) => `https://x.supabase.co/${i}.jpg`);
  assert.equal(store.addItem("t1", many).photos.length, 24);
});

test("an item walks every boss and stops for Josh's OK, never live", async () => {
  const item = store.addItem("t2", photos);
  const d = deps();
  const [done] = await pipeline.runQueue("t2", [item.id], d, 10);
  assert.equal(done.stage, "review");
  assert.equal(done.status, "needs_ok");
  assert.equal(done.draft.title, "Blue Denim Jacket, Used");
  assert.equal(done.price.basis, "real-data");
  assert.equal(done.price.suggested, 30);
  assert.ok(done.sku.startsWith("IN-"));
  assert.equal(d.calls[0].images.length, 2);
  assert.deepEqual(done.draft.flaws, ["cracked box edge"]);
  assert.match(d.calls[0].prompt, /cracked, bent or torn boxes/);
  assert.match(d.calls[1].prompt, /cracked box edge/);
  assert.match(d.calls[1].prompt, /MUST be stated/);
  assert.deepEqual(done.log.map((l) => l.boss), ["Identify boss", "Listing boss", "Price boss", "Draft boss"]);
});

test("no real price data means no guessed price", async () => {
  const item = store.addItem("t3", photos);
  const [done] = await pipeline.runQueue("t3", [item.id], deps({ priceLookup: async () => null }), 10);
  assert.equal(done.price.suggested, null);
  assert.equal(done.price.basis, "none");
});

test("an unsure buddy stops and asks, and a failure parks the item as stuck", async () => {
  const unsure = store.addItem("t4", photos);
  const ai = async () => ({ provider: "gemini", model: "m", text: JSON.stringify({ title: "Maybe a lamp", confidence: 0.2 }) });
  const [a] = await pipeline.runQueue("t4", [unsure.id], deps({ ai }), 10);
  assert.equal(a.status, "needs_ok");
  assert.equal(a.stage, "listing");

  const broken = store.addItem("t4", photos);
  const [b] = await pipeline.runQueue("t4", [broken.id], deps({ fetchPhoto: async () => { throw new Error("photo gone"); } }), 10);
  assert.equal(b.status, "stuck");
  assert.match(b.error, /photo gone/);
});

test("items stay private to their tenant", () => {
  const item = store.addItem("owner", photos);
  assert.equal(store.getItem("someone-else", item.id), null);
  assert.equal(store.listItems("someone-else").length, 0);
});

test("inventory-only scans are saved and skip the listing and price bosses", async () => {
  const item = store.addItem("inv", photos, new Date(), { mode: "inventory", disposition: "inventory" });
  const d = deps();
  let priced = 0;
  d.priceLookup = async () => { priced += 1; return { median: 5, low: 1, high: 9, count: 4 }; };
  const [done] = await pipeline.runQueue("inv", [item.id], d, 10);
  assert.equal(done.status, "approved");
  assert.equal(done.mode, "inventory");
  assert.equal(priced, 0);
  assert.ok(done.sku);
  assert.equal(d.calls.length, 1);
  assert.equal(done.log.some((l) => l.boss === "Listing boss"), false);
  assert.equal(done.log.some((l) => l.boss === "Price boss"), false);
  assert.match(done.log.map((l) => l.text).join(" "), /inventory/i);
});

test("items in one picture show one price and the price of the whole group", async () => {
  const item = store.addItem("grp", photos, new Date(), { batchId: "batch-grp01" });
  const ai = async (request) => {
    if (request.images) return { provider: "gemini", model: "m", text: JSON.stringify({ title: "Three mugs", brand: null, category: "kitchen", condition: "used", confidence: 0.9, flaws: [], itemCount: 3, samePicture: true, notes: "" }) };
    return { provider: "gemini", model: "m", text: JSON.stringify({ title: "Three mugs", description: "Three mugs together.", features: [], tags: [] }) };
  };
  const [done] = await pipeline.runQueue("grp", [item.id], deps({ ai }), 10);
  assert.equal(done.quantity, 3);
  assert.equal(done.samePicture, true);
  assert.equal(done.listingShape, "multi");
  assert.equal(done.price.suggested, 30);
  assert.equal(done.price.basis, "real-data");
  assert.equal(done.groupPrice.suggested, 90);
  assert.equal(done.groupPrice.basis, "calculated");
  assert.match(done.groupPrice.note, /not a separate sold/);
});

test("different items in one picture are priced one by one and summed", async () => {
  const item = store.addItem("mix", photos, new Date(), { batchId: "batch-mix01" });
  const looked = [];
  const ai = async (request) => {
    if (request.images) {
      return { provider: "gemini", model: "m", text: JSON.stringify({
        title: "Household lot", brand: null, category: "household", condition: "used", confidence: 0.9, flaws: [],
        itemCount: 3, samePicture: true,
        pieces: [{ name: "Blue mug", count: 1 }, { name: "Red lamp", count: 1 }, { name: "Toy car", count: 1 }],
        notes: "",
      }) };
    }
    return { provider: "gemini", model: "m", text: JSON.stringify({ title: "Household lot", description: "A mug, a lamp, and a toy car.", features: [], tags: [] }) };
  };
  const priceLookup = async (title) => {
    looked.push(title);
    if (title === "Blue mug") return { median: 4, low: 3, high: 6, count: 5 };
    if (title === "Red lamp") return { median: 10, low: 8, high: 14, count: 4 };
    return null;
  };
  const [done] = await pipeline.runQueue("mix", [item.id], deps({ ai, priceLookup }), 10);
  assert.equal(done.repeated, false);
  assert.deepEqual(done.contents.map((piece) => piece.name), ["Blue mug", "Red lamp", "Toy car"]);
  assert.equal(done.listingShape, "multi");
  assert.equal(done.price.suggested, null);
  assert.equal(done.groupPrice.basis, "partial");
  assert.equal(done.groupPrice.suggested, 14);
  assert.notEqual(done.groupPrice.suggested, 12);
  assert.match(done.groupPrice.note, /Toy car/);
  const car = done.groupPrice.pieces.find((piece) => piece.name === "Toy car");
  assert.equal(car.amount, null);
  assert.deepEqual(looked, ["Blue mug", "Red lamp", "Toy car"]);
});

test("separate picture groups are suggested as one variation listing", async () => {
  const batchId = "batch-jeans1";
  const first = store.addItem("jeans", photos, new Date(), { batchId });
  store.addItem("jeans", photos, new Date(), { batchId });
  const [done] = await pipeline.runQueue("jeans", [first.id], deps(), 1);
  assert.equal(done.listingShape, "variation");
  assert.match(done.listingShapeReason, /variation/);
});

test("Josh's edited title is kept when the listing boss runs", async () => {
  const item = store.addItem("edit", photos);
  store.updateItem("edit", item.id, () => ({ edits: { title: "Josh's jacket" } }));
  const [done] = await pipeline.runQueue("edit", [item.id], deps(), 10);
  assert.equal(done.draft.title, "Josh's jacket");
});

test("a pokemon scan keeps the card fields and does not invent a single price", async () => {
  const item = store.addItem("poke", photos, new Date(), { mode: "pokemon", disposition: "draft" });
  const identifyCard = async () => ({
    status: "confirmed",
    confidenceScore: 90,
    fields: { player: "Kyogre", set: "Base Set", cardNumber: "36", rarity: "Holo Rare", holo: true, graded: false, manufacturer: "Pokemon" },
  });
  let ladderCalls = 0;
  const gradeLadder = async (input) => {
    ladderCalls += 1;
    assert.equal(input.identityStatus, "confirmed");
    assert.equal(input.fields.player, "Kyogre");
    return { grades: [{ id: "raw", label: "Raw (ungraded)", quotes: [{ source: "eBay", kind: "asking", amount: 1.74, currency: "USD", note: "asking" }] }], notes: ["130point has no public price API"] };
  };
  const [done] = await pipeline.runQueue("poke", [item.id], deps({ identifyCard, gradeLadder }), 10);
  assert.equal(done.card.name, "Kyogre");
  assert.equal(done.card.set, "Base Set");
  assert.equal(done.card.cardNumber, "36");
  assert.equal(done.card.rarity, "Holo Rare");
  assert.equal(done.card.holo, true);
  assert.equal(done.price.suggested, null);
  assert.equal(done.price.basis, "none");
  assert.equal(ladderCalls, 1);
  assert.equal(done.gradeLadder.grades[0].quotes[0].kind, "asking");
  assert.match(done.draft.description, /Kyogre/);
});

test("photos are only sent to providers that can see, and paid ones stay held", async () => {
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(url);
    return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: "{}" }] } }] }) };
  };
  const result = await router.generateText(
    { prompt: "look", images: [{ mediaType: "image/jpeg", base64: "AAAA" }] },
    { env: { GEMINI_API_KEY: "k", GROQ_API_KEY: "k" }, fetchImpl },
  );
  assert.equal(result.provider, "gemini");
  await assert.rejects(
    router.generateText({ prompt: "look", images: [{ mediaType: "image/jpeg", base64: "AAAA" }] }, { env: { GROQ_API_KEY: "k", OPENAI_API_KEY: "k" }, fetchImpl, hold: (p) => (p === "openai" ? "held" : null) }),
    /No AI is available/,
  );
});
