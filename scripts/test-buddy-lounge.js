const test = require("node:test");
const assert = require("node:assert/strict");
const { loadTsModule } = require("./helpers/load-ts");

const lounge = loadTsModule("lib/buddy/lounge.ts");
const tools = loadTsModule("lib/buddy/tools.ts");
const brain = loadTsModule("lib/buddy/brain.ts");

// All queue fixtures are inline; tests never read or write data/.
const fixture = [
  { id: "l-1", tenantId: "t1", photos: ["https://img.example/a.jpg"], stage: "review", status: "needs_ok", draft: { title: "Blue Denim Jacket" }, price: { suggested: 24, basis: "real-data", note: "median" }, sku: "IN-1", log: [], error: null, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z" },
  { id: "l-2", tenantId: "t1", photos: ["https://img.example/b.jpg"], stage: "listing", status: "stuck", draft: { title: "Canvas Tote" }, price: null, sku: null, log: [], error: "Needs a check", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-02T00:00:01.000Z" },
  { id: "l-3", tenantId: "t1", photos: ["https://img.example/c.jpg"], stage: "price", status: "queued", draft: { title: "Vintage Radio" }, price: null, sku: null, log: [], error: null, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-02T00:00:02.000Z" },
];
const deps = { listProducts: async () => [], listOrders: async () => [], listLoungeItems: async () => fixture };

test("Lounge summary counts stage and status and names items waiting on Josh", () => {
  const summary = lounge.loungeSummary(fixture);
  assert.equal(summary.total, 3);
  assert.deepEqual(summary.byStage, { review: 1, listing: 1, price: 1 });
  assert.deepEqual(summary.byStatus, { needs_ok: 1, stuck: 1, queued: 1 });
  assert.deepEqual(summary.waitingOnJosh.map((item) => item.title), ["Blue Denim Jacket", "Canvas Tote"]);
});

test("Buddy Lounge tools answer a count, search by item name, and only propose changes", async () => {
  const count = await tools.runTool("lounge_summary", {}, deps);
  assert.equal(count.result.total, 3);
  assert.equal(count.result.waitingOnJosh.length, 2);
  const search = await tools.runTool("lounge_search", { query: "denim jacket" }, deps);
  assert.equal(search.result.items[0].id, "l-1");
  const propose = await tools.runTool("propose_lounge_action", { id: "l-1", operation: "approve" }, deps);
  assert.equal(propose.action.type, "lounge_action");
  assert.equal(propose.action.operation, "approve");
  assert.match(propose.action.summary, /will not go live/);
  assert.equal(fixture[0].status, "needs_ok", "proposal must not mutate the queue");
  assert.equal(propose.action.type === "post_listing", false);
});

test("approve/reject/move/price proposals require real items and valid details", () => {
  assert.match(lounge.proposeLoungeAction(null, "reject").error, /find/);
  assert.ok(lounge.proposeLoungeAction(fixture[2], "approve").error);
  assert.ok(lounge.proposeLoungeAction(fixture[2], "move", { stage: "not-a-stage" }).error);
  assert.ok(lounge.proposeLoungeAction(fixture[2], "price", { price: -4 }).error);
  assert.ok(lounge.proposeLoungeAction(fixture[2], "price", { price: "" }).error);
  assert.equal(lounge.proposeLoungeAction(fixture[2], "move", { stage: "draft" }).action.toStage, "draft");
  assert.equal(lounge.proposeLoungeAction(fixture[2], "price", { price: 18.5 }).action.toPrice, 18.5);
});

test("confirmation applies only the selected Lounge action and never publishes", () => {
  const item = { ...fixture[0], log: [] };
  let saved;
  const save = (change) => { saved = { ...item, ...change }; return saved; };
  const action = lounge.proposeLoungeAction(item, "approve").action;
  const result = lounge.applyLoungeAction(item, action, save);
  assert.equal(result.ok, true);
  assert.equal(saved.status, "approved");
  assert.match(result.message, /nothing was posted/);
  assert.equal(saved.log.at(-1).boss, "Josh via Buddy");

  const priceItem = { ...fixture[2], log: [] };
  const priceAction = lounge.proposeLoungeAction(priceItem, "price", { price: 31.25 }).action;
  const priceResult = lounge.applyLoungeAction(priceItem, priceAction, save);
  assert.equal(priceResult.ok, true);
  assert.equal(saved.manualPrice, 31.25);
  assert.equal(saved.price.suggested, 31.25);
  assert.match(priceResult.message, /Nothing was posted/);
});

test("Lounge notifications report new finished or needs-me states only", () => {
  const updates = lounge.loungeUpdates(fixture, Date.parse("2026-01-02T00:00:00.500Z"));
  assert.deepEqual(updates.map((item) => item.kind), ["needs_me"]);
  assert.equal(updates[0].title, "Canvas Tote");
  const finished = lounge.loungeUpdates(fixture, Date.parse("2026-01-01T23:59:59.000Z"));
  assert.equal(finished.find((item) => item.id === "l-1").kind, "finished");
});

test("Buddy chat only releases paid providers when Lounge explicitly enables them", () => {
  const held = brain.providerHold(false);
  const allowed = brain.providerHold(true);
  for (const provider of ["deepseek", "openai", "anthropic"]) {
    assert.ok(held(provider));
    assert.equal(allowed(provider), null);
  }
  for (const provider of ["gemini", "groq", "mistral", "github", "nvidia", "huggingface", "local"]) {
    assert.equal(held(provider), null);
    assert.equal(allowed(provider), null);
  }
});
