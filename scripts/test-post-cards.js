const test = require("node:test");
const assert = require("node:assert");
const { buildCard, trimTitle, SITES } = require("../lib/postCards");

const accounts = [
  { marketplace: "ebay", status: "connected" },
  { marketplace: "facebook", status: "connected" },
  { marketplace: "instagram", status: "connected" },
  { marketplace: "etsy", status: "error", last_error: "no shop connected" },
];
const item = { sku: "BL-1", title: "Nike Windbreaker Jacket Mens Large Blue", price: 24.99, image_url: "https://x/y.jpg" };
const byId = (card, id) => card.sites.find((s) => s.id === id);

test("card shows every site, nine of them", () => {
  assert.strictEqual(buildCard(item, accounts).sites.length, SITES.length);
  assert.strictEqual(SITES.length, 9);
});
test("connected sites are ready and listed for posting", () => {
  const c = buildCard(item, accounts);
  assert.strictEqual(byId(c, "ebay").state, "ready");
  assert.deepStrictEqual(c.readyPlatforms.sort(), ["ebay", "facebook", "instagram"]);
});
test("errored and missing accounts need Josh, with the reason", () => {
  const c = buildCard(item, accounts);
  assert.strictEqual(byId(c, "etsy").state, "needs_you");
  assert.match(byId(c, "etsy").reason, /no shop connected/);
  assert.strictEqual(byId(c, "bonanza").state, "needs_you");
});
test("a site with no direct integration is manual, not ready", () => {
  assert.strictEqual(byId(buildCard(item, [{ marketplace: "whatnot", status: "connected" }]), "whatnot").state, "manual");
});
test("no price blocks every site and nothing is posted", () => {
  const c = buildCard({ ...item, price: 0 }, accounts);
  assert.ok(c.sites.every((s) => s.state === "fix"));
  assert.deepStrictEqual(c.readyPlatforms, []);
  assert.deepStrictEqual(c.problems, ["set a price above $0"]);
});
test("instagram and tiktok need a photo", () => {
  const c = buildCard({ ...item, image_url: null }, accounts);
  assert.strictEqual(byId(c, "instagram").state, "fix");
  assert.strictEqual(byId(c, "ebay").state, "ready");
});
test("a title over a site's limit is a fix with a trim size, other sites stay ready", () => {
  const long = { ...item, title: "Nike Windbreaker Jacket Mens Large Blue Lightweight Zip Pockets Hooded Spring Fall Running Gym Travel Rain" };
  const c = buildCard(long, accounts);
  assert.strictEqual(byId(c, "ebay").state, "fix");
  assert.strictEqual(byId(c, "ebay").trimTo, 80);
  assert.strictEqual(byId(c, "facebook").state, "ready");
});
test("trimTitle cuts at a word and stays within the limit", () => {
  const t = trimTitle("Nike Windbreaker Jacket Mens Large Blue Lightweight Zip Pockets Hooded Spring Fall Running", 40);
  assert.ok(t.length <= 40);
  assert.ok(!/\s$/.test(t));
  assert.strictEqual(t, "Nike Windbreaker Jacket Mens Large Blue");
});

const { detectType, missingDetails } = require("../lib/postCards");

test("jeans missing details are named and block every site", () => {
  const jeans = { sku: "J1", title: "True Religion Jeans", description: "", price: 59.99, image_url: "https://x/j.jpg" };
  assert.strictEqual(detectType(jeans).id, "jeans");
  assert.deepStrictEqual(missingDetails(jeans).missing, ["waist size", "inseam length", "wash or color"]);
  const c = buildCard(jeans, accounts);
  assert.ok(c.sites.every((s) => s.state === "fix"));
  assert.deepStrictEqual(c.readyPlatforms, []);
  assert.match(c.problems[0], /waist size/);
});
test("a filled-in pair of jeans goes green", () => {
  const jeans = { sku: "J2", title: "True Religion Ricky Jeans Mens 34 x 32 Dark Wash", description: "Waist 34, inseam 32, dark indigo wash, light wear on hem.", price: 59.99, image_url: "https://x/j.jpg" };
  assert.deepStrictEqual(missingDetails(jeans).missing, []);
  assert.deepStrictEqual(buildCard(jeans, accounts).readyPlatforms.sort(), ["ebay", "facebook", "instagram"]);
});
test("transformers need the line, completeness and box status", () => {
  const t = { sku: "T1", title: "Transformers Toy", description: "", price: 30, image_url: "https://x/t.jpg" };
  assert.strictEqual(detectType(t).id, "transformers");
  assert.deepStrictEqual(missingDetails(t).missing, ["character or line", "complete or missing parts", "box or loose"]);
  const full = { ...t, title: "Transformers G1 Optimus Prime 1984 Loose", description: "Complete with all weapons and trailer. No box." };
  assert.deepStrictEqual(missingDetails(full).missing, []);
});
test("an item that is neither type is not held up by detail checks", () => {
  assert.deepStrictEqual(missingDetails(item), { type: null, missing: [] });
});
