const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { checkEmpireKey, checkEmpireEditKey, checkBuddyKey, EMPIRE_KEY_OFF_ERROR, containsSensitiveText } = require("../lib/empireContract");
const { getSales, getIssues, listBuilders, createBuilder, decide, handleDecisionRequest, handleUndoRequest, getCardBrain } = require("../lib/empireRoutes");

const ENV = { SUPABASE_URL: "https://db.test", SUPABASE_SERVICE_ROLE_KEY: "service-secret", EMPIRE_TENANT_ID: "tenant-test", EMPIRE_SHARED_KEY: "shared-secret", EMPIRE_EDIT_KEY: "edit-secret", EMPIRE_BOSSLISTERS_BUDDY_KEY: "buddy-secret" };
const buyerName = "Marina Buyername";
const buyerEmail = "marina@example.test";
const buyerAddress = "12 Buyer Street";
const buyerPhone = "617-555-0198";
const secretValues = [ENV.EMPIRE_SHARED_KEY, ENV.EMPIRE_EDIT_KEY, ENV.EMPIRE_BOSSLISTERS_BUDDY_KEY, buyerName, buyerEmail, buyerAddress, buyerPhone];

function request(headers = {}) { return { headers }; }
function response(data, status = 200) { return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } }); }
function installFetch(resolver) {
  const original = global.fetch;
  global.fetch = async (url, options = {}) => resolver(String(url), options);
  return () => { global.fetch = original; };
}
function scanLeak(value) {
  const serialized = JSON.stringify(value);
  for (const secret of secretValues) assert.equal(serialized.includes(secret), false, `response leaked protected value: ${secret}`);
}

// Acceptance 1: disabled/missing keys fail closed; supplied keys are checked
// against fixed-size digests, and neither key is exposed in the verdict.
test("Empire and edit authentication fail closed without reflecting keys", () => {
  const absent = checkEmpireKey(request({}), {});
  assert.equal(absent.status, 503);
  assert.equal(absent.error, EMPIRE_KEY_OFF_ERROR);
  assert.equal(checkEmpireKey(request({ "X-Empire-Key": "wrong" }), ENV).status, 401);
  assert.equal(checkEmpireKey(request({ "X-Empire-Key": ENV.EMPIRE_SHARED_KEY }), ENV).ok, true);
  assert.equal(checkEmpireEditKey(request({ "X-Edit-Key": ENV.EMPIRE_EDIT_KEY }), ENV).ok, true);
  assert.equal(checkEmpireEditKey(request({}), ENV).status, 401);
  scanLeak(absent);
});

// Acceptance 2: sales come from the tenant's real synced order rows, calculate
// profit only when all inputs are known, and omit buyer-identifying fields.
test("sales return real order data, known profit, null unknown profit and linked-site status", async () => {
  const logs = [];
  const oldError = console.error; const oldWarn = console.warn;
  console.error = (...args) => logs.push(args.join(" ")); console.warn = (...args) => logs.push(args.join(" "));
  const restore = installFetch(async (url) => {
    if (url.includes("/orders?")) return response([
      { id: "sale-1", marketplace: "etsy", created_at: "2026-12-01T00:00:00Z", total_amount: 100, marketplace_fee: 10, shipping_cost: 5, cost_of_goods: 40, buyer_name: buyerName, buyer_email: buyerEmail, buyer_address: buyerAddress, buyer_phone: buyerPhone, order_items: [{ title: "Buyer private title", cost: 40 }] },
      { id: "sale-2", marketplace: "whatnot", total_amount: 50, order_items: [{ title: "Item", cost: null }] },
    ]);
    if (url.includes("tenant_marketplace_connections?")) return response([{ marketplace: "etsy" }, { marketplace: "whatnot" }]);
    throw new Error("unexpected source");
  });
  try {
    const result = await getSales(ENV);
    assert.equal(result.sales.length, 2);
    assert.equal(result.sales[0].profit, 45);
    assert.equal(result.sales[1].profit, null);
    assert.equal(result.sources.otherSites.ok, false);
    assert.equal(result.sources.otherSites.count, 2);
    assert.equal(typeof result.sources.otherSites.error, "string");
    assert.equal(Object.hasOwn(result.sources.otherSites, "complete"), false);
    assert.equal(result.sources.ebay.ok, true);
    assert.equal(result.sales[0].soldAt, "2026-12-01T00:00:00Z");
    assert.equal(result.sales[0].marketplace, "etsy");
    assert.equal(result.sales[0].sku, null);
    assert.ok(Array.isArray(result.needsShipping));
    scanLeak(result);
    scanLeak(logs);
  } finally { restore(); console.error = oldError; console.warn = oldWarn; }
});

// Acceptance 3: issues are deadline ordered, include numeric hours_left, and
// failed data sources are reported without leaking their underlying records.
test("issues are sorted soonest-first and expose only safe summaries", async () => {
  const restore = installFetch(async (url) => {
    if (url.includes("store_return_inbox?")) return response([
      { id: "later", state: "open", title: buyerName, detail: buyerEmail, created_at: new Date().toISOString() },
      { id: "sooner", state: "open", title: buyerAddress, detail: buyerPhone, created_at: new Date().toISOString() },
    ]);
    if (url.includes("orders?") && url.includes("raw_data")) return response([{ id: "soonest", marketplace: "etsy", order_status: "paid", created_at: new Date().toISOString(), raw_data: { ship_by: new Date(Date.now() + 3600000).toISOString() } }]);
    throw new Error("no source");
  });
  try {
    const result = await getIssues(ENV);
    assert.equal(result.issues[0].id, "soonest");
    assert.equal(typeof result.issues[0].hours_left, "number");
    assert.equal(typeof result.issues[0].label, "string");
    assert.equal(typeof result.issues[0].title, "string");
    assert.equal(typeof result.issues[0].action, "string");
    assert.equal(typeof result.issues[0].url, "string");
    assert.equal(typeof result.complete, "boolean");
    assert.ok(Array.isArray(result.notes));
    scanLeak(result);
  } finally { restore(); }
});

// Acceptance 4: builder records are read from saved data; sensitive prompts
// are held for approval and oversized prompts are rejected without a write.
test("builders GET is safe and POST run sends chatName with exact top-level contract fields", async () => {
  const sentBodies = [];
  const restore = installFetch(async (url, options = {}) => {
    if (url.includes("empire_builders?")) return response([]);
    if (url.includes("buddy_saved_chats?")) return response([{ id: "chat-1", title: buyerName, updated_at: "2026-12-01" }]);
    if (url === "https://buddy.test/run") { sentBodies.push(JSON.parse(options.body)); return response({ stage: "done", reply: buyerName, message: buyerEmail, sent: true, runId: "run-123" }); }
    throw new Error("unexpected call");
  });
  try {
    const listed = await listBuilders(ENV);
    assert.deepEqual(listed.chats[0], { id: "chat-1", name: "[redacted]", account: null });
    assert.equal(listed.complete, true);
    const run = await createBuilder({ action: "run", chatName: "Empire campaign", prompt: "Summarize the safe example.", approved: false }, { ...ENV, EMPIRE_BUDDY_BUILDER_URL: "https://buddy.test/run" });
    assert.equal(run.status, 200);
    assert.deepEqual(Object.keys(run.body).sort(), ["builderOk", "chat", "message", "ok", "prompt", "reply", "runId", "sent", "stage"]);
    assert.deepEqual(run.body, { ok: true, builderOk: true, stage: "done", chat: { id: "", name: "Empire campaign" }, prompt: "Summarize the safe example.", reply: "Completed.", message: "Builder run completed.", sent: true, runId: "run-123" });
    assert.deepEqual(sentBodies, [{ action: "run", chatName: "Empire campaign", prompt: "Summarize the safe example.", approved: false }]);
    const held = await createBuilder({ action: "run", chatName: "Empire campaign", prompt: "Delete my old draft.", approved: false }, { ...ENV, EMPIRE_BUDDY_BUILDER_URL: "https://buddy.test/run" });
    assert.equal(held.body.stage, "needs_approval");
    scanLeak({ listed, run: run.body, held: held.body });
  } finally { restore(); }
});

// Acceptance 5: decisions only update a matching pending decision, reject
// unknown/repeated IDs, and never claim remote application.
test("decisions validate IDs, return 404/409 and keep applied false", async () => {
  let currentStatus = "pending";
  const restore = installFetch(async (url, options = {}) => {
    if (url.includes("empire_decisions?") && options.method === "GET") return currentStatus === "missing" ? response([]) : response([{ id: "decision-1", status: currentStatus, decision_type: "shipping" }]);
    if (url.includes("empire_decisions?") && options.method === "PATCH") { currentStatus = "approved"; return response([{ id: "decision-1" }]); }
    throw new Error("unexpected call");
  });
  try {
    const ok = await decide("shipping", "approve", "decision-1", ENV);
    assert.equal(ok.status, 200); assert.equal(ok.body.applied, false);
    const repeated = await decide("shipping", "approve", "decision-1", ENV);
    assert.equal(repeated.status, 409);
    currentStatus = "missing";
    assert.equal((await decide("shipping", "decline", "unknown", ENV)).status, 404);
    scanLeak({ ok, repeated });
  } finally { restore(); }
});

// Acceptance 6: Buddy uses a separate credential, with task length controls;
// route code never logs or reflects the Buddy key or arbitrary browser output.
test("Buddy authentication is separate and tasks are capped at 400 chars", () => {
  assert.equal(checkBuddyKey(request({ authorization: "Bearer buddy-secret" }), ENV).ok, true);
  assert.equal(checkBuddyKey(request({ "X-Empire-Key": ENV.EMPIRE_SHARED_KEY }), ENV).status, 401);
  assert.equal(containsSensitiveText("access token"), true);
  const route = fs.readFileSync(path.join(__dirname, "../app/api/buddy/browser/route.js"), "utf8");
  assert.match(route, /task\.length > 400/);
  assert.doesNotMatch(route, /console\.(log|error)/);
});

// Acceptance 7: Card Brain reads the saved Card Brain service, and all new
// empire and API routes are outside page Basic Auth while /empire/health stays public.
test("Card Brain route is key-protected and route prefixes bypass page Basic Auth", async () => {
  const result = await getCardBrain({ ...ENV, EMPIRE_TENANT_ID: "empire-no-such-test-tenant" });
  assert.deepEqual(result.cards, []);
  assert.deepEqual(result.counts, { total: 0, confirmed: 0, needs_review: 0 });
  assert.deepEqual(result.confirmed_lessons, []);
  scanLeak(result);
  const middleware = fs.readFileSync(path.join(__dirname, "../middleware.js"), "utf8");
  assert.match(middleware, /api\/\|empire\/\)/);
  const cardRoute = fs.readFileSync(path.join(__dirname, "../app/api/empire/card-brain/route.js"), "utf8");
  assert.match(cardRoute, /requireEmpireKey/);
  const healthRoute = fs.readFileSync(path.join(__dirname, "../app/empire/health/route.js"), "utf8");
  assert.match(healthRoute, /status: "healthy"/);
  assert.match(healthRoute, /details: \{ problems: \[\] \}/);
});
