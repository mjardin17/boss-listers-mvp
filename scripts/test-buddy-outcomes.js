// Every request ends in something Josh can see. Never silence.
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadTsModule } = require("./helpers/load-ts");
const brain = loadTsModule("lib/buddy/brain.ts");

const products = [{ sku: "TF-1", title: "Transformers box", price: 45, quantity: 1, status: "active" }];
const orders = [{ marketplace: "ebay", total_price: 31.5, sold_at: new Date().toISOString(), buyer_name: "Alice Buyer" }];
const deps = { listProducts: async () => products, listOrders: async () => orders };
const ctx = { page: "/stock", lessons: [], allowPaid: false };
const ask = (text, replies, over = {}) => {
  const queue = [...replies];
  const fetchImpl = async (url) => {
    if (url.endsWith("/api/tags")) return { ok: true, status: 200, json: async () => ({ models: [] }) };
    if (!queue.length) throw new Error("model is off");
    return { ok: true, status: 200, text: async () => "", json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(queue.shift()) }] } }] }) };
  };
  return brain.buddyTurn([{ role: "user", text }], ctx, { ...deps, ...over }, { env: { GEMINI_API_KEY: "test" }, fetchImpl });
};
const sales = { tool: "sales_recent", args: { days: 1 } };

test("an answer carries the real records it came from, without the buyer", async () => {
  const out = await ask("what sold today", [sales, { reply: "One sale." }]);
  assert.equal(out.outcome, "answered");
  assert.deepEqual(out.checked, ["sales records, last day"]);
  assert.match(out.data, /1 order, \$31\.50/);
  assert.doesNotMatch(JSON.stringify(out), /Alice/);
});

test("a blank AI still shows what was looked up", async () => {
  const out = await ask("list my stock", [{ tool: "inventory_search", args: { query: "" } }, {}]);
  assert.equal(out.outcome, "answered");
  assert.match(out.reply, /came back blank/);
  assert.match(out.data, /Transformers box: \$45\.00, 1 in stock/);
});

test("an AI that dies after the lookup does not lose the records", async () => {
  const out = await ask("what sold today", [sales]);
  assert.match(out.reply, /stopped before/);
  assert.match(out.data, /\$31\.50/);
});

test("a blank AI with nothing looked up says so and offers what to do next", async () => {
  const out = await ask("tell me something", [{}]);
  assert.equal(out.outcome, "failed");
  assert.match(out.reply, /came back blank.*Nothing was changed/);
  assert.equal(out.retry, "tell me something");
  assert.equal(out.offerLounge, true);
});

test("a lookup that fails is admitted; the AI is not asked to guess", async () => {
  const out = await ask("what sold today", [sales, { reply: "You sold 12 things!" }], { listOrders: async () => { throw new Error("db down"); } });
  assert.equal(out.outcome, "failed");
  assert.match(out.reply, /sales recent lookup did not work/);
  assert.doesNotMatch(out.reply, /12 things|db down/);
  const broken = await ask("fix my broken listings", [], { listProducts: async () => { throw new Error("db down"); } });
  assert.equal(broken.outcome, "failed");
});

test("going round in circles ends plainly", async () => {
  const out = await ask("what sold today", [sales, sales, sales, sales]);
  assert.match(out.data, /\$31\.50/);
  assert.doesNotMatch(out.reply, /got stuck/);
});

test("an answer about records with no lookup is marked", async () => {
  const out = await ask("what sold today", [{ reply: "You sold 5 items." }]);
  assert.match(out.note, /No records were looked up/);
  assert.equal((await ask("hi", [{ reply: "Hi Josh." }])).note, undefined);
});

test("anything that changes something waits for his OK", async () => {
  const out = await ask("lower the box to 40", [{ tool: "propose_price", args: { sku: "TF-1", price: 40 } }, { reply: "Check the card." }]);
  assert.equal(out.outcome, "needs_ok");
  assert.equal(out.actions.length, 1);
});
