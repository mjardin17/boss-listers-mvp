const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { loadTsModule } = require("./helpers/load-ts");

const tools = loadTsModule("lib/buddy/tools.ts");
const brain = loadTsModule("lib/buddy/brain.ts");
const lessons = loadTsModule("lib/buddy/lessons.ts");
const router = loadTsModule("lib/assistant/providerRouter.ts");

const products = [
  { sku: "IH-1", title: "Transformers Optimus Prime", price: 40, quantity: 1, status: "active" },
  { sku: "IH-2", title: "Blue denim jacket", price: 25, quantity: 2, status: "draft" },
];
const deps = { listProducts: async () => products, listOrders: async () => [{ marketplace: "ebay", total: 20, created_at: "x" }, { marketplace: "etsy", order_total: 5 }] };

test("inventory search and summary read real rows", async () => {
  const s = await tools.runTool("inventory_search", { query: "transformers" }, deps);
  assert.equal(s.result.found, 1);
  const sum = await tools.runTool("inventory_summary", {}, deps);
  assert.equal(sum.result.units, 3);
});

test("sales_recent adds up orders", async () => {
  const r = await tools.runTool("sales_recent", { days: 7 }, deps);
  assert.equal(r.result.orders, 2);
  assert.equal(r.result.revenue, 25);
});

test("price and post are proposals only, never executed", async () => {
  const p = await tools.runTool("propose_price", { sku: "IH-1", price: 35 }, deps);
  assert.equal(p.action.type, "set_price");
  assert.equal(p.action.to, 35);
  const bad = await tools.runTool("propose_price", { sku: "IH-1", price: -1 }, deps);
  assert.ok(!bad.action);
  const post = await tools.runTool("propose_post", { sku: "IH-2", platforms: "ebay and Depop, tiktok" }, deps);
  assert.deepEqual(post.action.platforms, ["ebay", "depop", "tiktok-shop"]);
  const none = await tools.runTool("propose_post", { sku: "nope", platforms: ["ebay"] }, deps);
  assert.ok(!none.action);
});

test("paid buddies are held unless the Lounge allows them; deepseek stays in the chain", async () => {
  assert.ok(router.PROVIDER_ORDER.includes("deepseek"));
  const held = brain.providerHold(false);
  assert.ok(held("openai") && held("anthropic"));
  assert.equal(held("deepseek"), null);
  assert.equal(held("groq"), null);
  assert.equal(brain.providerHold(true)("openai"), null);
});

test("a buddy turn runs a tool then answers, and a proposal makes a card", async () => {
  const replies = [
    JSON.stringify({ tool: "inventory_search", args: { query: "jacket" } }),
    JSON.stringify({ tool: "propose_price", args: { sku: "IH-2", price: 22 } }),
    JSON.stringify({ reply: "Lined up $22." }),
  ];
  const fetchImpl = async () => ({ ok: true, status: 200, text: async () => "", json: async () => ({ candidates: [{ content: { parts: [{ text: replies.shift() }] } }] }) });
  const out = await brain.buddyTurn([{ role: "user", text: "fix the jacket price" }], { page: "/stock", lessons: [], allowPaid: false },
    deps, { env: { GEMINI_API_KEY: "test" }, fetchImpl });
  assert.equal(out.reply, "Lined up $22.");
  assert.equal(out.actions.length, 1);
});

test("lessons are saved, deduped, cleaned and used in the prompt", () => {
  process.env.BUDDY_LESSONS_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "buddy-")), "l.json");
  const a = lessons.saveLesson({ kind: "avoid", text: "Never list jeans without the waist  size. key gsk_abcdefghijklmnop1234" });
  assert.ok(a.added && !a.added.text.includes("gsk_"));
  assert.equal(lessons.saveLesson({ text: a.added.text }).added, null);
  assert.ok(brain.buildSystem({ page: "/cards", lessons: lessons.loadLessons(), allowPaid: false }).includes("waist"));
  assert.ok(lessons.looksLikeCorrection("No, that is the wrong price"));
  assert.ok(!lessons.looksLikeCorrection("what sold this week"));
});

test("lounge paid switch fails closed", async () => {
  delete process.env.CHAT_ALLOW_PAID;
  assert.equal(await lessons.loungeAllowsPaid(async () => { throw new Error("off"); }), false);
  assert.equal(await lessons.loungeAllowsPaid(async () => ({ ok: true, json: async () => ({ allow_paid: true }) })), true);
});

test("the buddy can open the storefronts page, and only known pages", async () => {
  const ok = await tools.runTool("open_page", { page: "Storefronts" }, deps);
  assert.equal(ok.navigate, "/storefronts");
  assert.equal((await tools.runTool("open_page", { page: "/store" }, deps)).navigate, "/storefronts");
  const bad = await tools.runTool("open_page", { page: "https://evil.example" }, deps);
  assert.equal(bad.navigate, undefined);
  const replies = [JSON.stringify({ tool: "open_page", args: { page: "storefronts" } }), JSON.stringify({ reply: "Here are your storefronts." })];
  const fetchImpl = async () => ({ ok: true, status: 200, text: async () => "", json: async () => ({ candidates: [{ content: { parts: [{ text: replies.shift() }] } }] }) });
  const out = await brain.buddyTurn([{ role: "user", text: "pull up my storefronts" }], { page: "/home", lessons: [], allowPaid: false },
    deps, { env: { GEMINI_API_KEY: "test" }, fetchImpl });
  assert.equal(out.navigate, "/storefronts");
});
