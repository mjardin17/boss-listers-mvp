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

test("only https photo links are accepted, and no more than 8", () => {
  assert.equal(store.addItem("t1", ["http://bad.example/a.jpg", "javascript:alert(1)"]), null);
  const many = Array.from({ length: 12 }, (_, i) => `https://x.supabase.co/${i}.jpg`);
  assert.equal(store.addItem("t1", many).photos.length, 8);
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

test("a trading card in the pile gets Raw and PSA 10 / 9 / 8 prices", async () => {
  const item = store.addItem("t9", photos);
  const ai = async (request) => (request.images
    ? { provider: "gemini", model: "m", text: JSON.stringify({ title: "Kyogre 036/159 Holo", category: "trading card", condition: "used", confidence: 0.9, flaws: [], card: { name: "Kyogre", set: "Crown Zenith", number: "036/159", year: "2023" } }) }
    : { provider: "gemini", model: "m", text: JSON.stringify({ title: "Kyogre 036/159 Holo", description: "Kyogre card." }) });
  let asked = null;
  const cardGrades = async (card) => { asked = card; return [{ label: "Raw (ungraded)", median: 1.8, listings: 30, sold: "s" }, { label: "PSA 10", median: 130, listings: 4, sold: "s" }]; };
  const [done] = await pipeline.runQueue("t9", [item.id], deps({ ai, cardGrades }), 10);
  assert.equal(asked.number, "036/159");
  assert.equal(done.price.grades.length, 2);
  assert.match(done.log.find((l) => l.boss === "Price boss").text, /PSA 10 \$130/);
});

test("a price Josh confirmed in Buddy chat survives the Lounge price stage without another lookup", async () => {
  const row = store.addItem("tenant-manual-price", photos);
  store.updateItem("tenant-manual-price", row.id, () => ({ stage: "price", status: "queued", draft: { title: "Real Item" }, manualPrice: 17.25 }));
  const done = await pipeline.advanceItem("tenant-manual-price", row.id, {
    fetchPhoto: async () => ({ mediaType: "image/jpeg", base64: "AAAA" }),
    priceLookup: async () => { throw new Error("manual price must bypass lookup"); },
    saveDraft: async () => "IN-MANUAL",
  });
  assert.equal(done.price.suggested, 17.25);
  assert.match(done.price.note, /Set by Josh/);
});

test("a die-cast car sold 'on Card' stays in the diecast lane, not trading cards", () => {
  for (const title of [
    "Disney Pixar Cars Flo Diecast Car Mattel New on Card",
    "Mattel Disney Pixar Cars Barry Depedal Die-Cast Toy Car New",
    "Disney Pixar Cars Fillmore Race to Celebrate Mattel Toy Vehicle",
  ]) {
    const out = pipeline.classify({ title, brand: "Mattel", category: "Toys & Games", condition: "new", flaws: [], confidence: 0.9 });
    assert.equal(out.lane, "diecast", title);
  }
  const card = pipeline.classify({ title: "Pokemon Kyogre 036/159 Holo Rare Trading Card", brand: "Pokemon", category: "Toys & Games", condition: "used", flaws: [], confidence: 0.9 });
  assert.equal(card.lane, "cards");
});

test("treasure hunt / super treasure hunt / premium diecast route to solo draft, never a group", () => {
  const th = pipeline.classify({ title: "2024 Hot Wheels Mainline Treasure Hunt #42", brand: "Hot Wheels", category: "diecast cars", condition: "used", flaws: [], confidence: 0.95 });
  assert.equal(th.lane, "diecast");
  assert.equal(th.groupKey, null);
  assert.equal(th.solo, true);
  assert.match(th.soloReason, /treasure hunt/i);

  const sth = pipeline.classify({ title: "2024 Hot Wheels Super Treasure Hunt Lamborghini", brand: "Hot Wheels", category: "diecast cars", condition: "used", flaws: [], confidence: 0.95 });
  assert.equal(sth.lane, "diecast");
  assert.equal(sth.groupKey, null);
  assert.equal(sth.solo, true);
  assert.match(sth.soloReason, /treasure hunt/i);

  const premium = pipeline.classify({ title: "2024 Hot Wheels Car Culture Premium #1/10", brand: "Hot Wheels", category: "diecast cars", condition: "used", flaws: [], confidence: 0.95 });
  assert.equal(premium.lane, "diecast");
  assert.equal(premium.groupKey, null);
  assert.equal(premium.solo, true);
  assert.match(premium.soloReason, /treasure hunt|premium/i);

  const regular = pipeline.classify({ title: "2024 Hot Wheels Mainline Muscle Car #42", brand: "Hot Wheels", category: "diecast cars", condition: "used", flaws: [], confidence: 0.95 });
  assert.equal(regular.lane, "diecast");
  assert.equal(regular.groupKey, "diecast:mainline muscle cars");
  assert.equal(regular.solo, false);
});

test("Base Set 2 Charizard 4/130 is blocked from entering a group draft", () => {
  // classify routes it to solo, so it never reaches addVariation
  const classified = pipeline.classify({ title: "Base Set 2 Charizard 4/130", brand: "Pokemon", set: "Base Set 2", number: "4/130", year: "1999", flaws: [], confidence: 0.99 });
  assert.equal(classified.solo, true);
  assert.equal(classified.groupKey, null);

  // addVariation must reject it even if called directly
  const drafts = loadTsModule("lib/intake/groupDrafts.ts");
  const blocked = drafts.addVariation("tenant-charizard", "item-charizard-1", "cards:commons:Base Set 2", "cards", {
    name: "Base Set 2 Charizard 4/130",
    photoUrl: null,
    quantity: 1,
    priceSuggested: null,
    priceBasis: "none",
    attributes: {},
    location: null,
  });
  assert.equal(blocked, null);
});
