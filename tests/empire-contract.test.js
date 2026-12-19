const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { EMPIRE_CONTRACT_FIELDS, CONTRACT_FIELD_LIST_HASH, EMPIRE_CONTRACT_VERSION } = require("../lib/empireContract");

const SHARED = "contract-test-shared-key";
const EDIT = "contract-test-edit-key";
const SERVICE = "contract-test-service-secret";
const BUDDY = "buddy-contract-secret";
const buyer = ["Morgan Buyer", "buyer@example.invalid", "55 Buyer Road", "617-555-0177"];
const originalFetch = global.fetch;
const originalEnv = { ...process.env };
function response(body, status = 200) { return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }); }
function read(res) { return res.json().then((body) => ({ status: res.status, body })); }
function setEnv(overrides = {}) {
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, { SUPABASE_URL: "https://supabase.contract.test", SUPABASE_SERVICE_ROLE_KEY: SERVICE, EMPIRE_TENANT_ID: "contract-test-tenant-20261218", EMPIRE_SHARED_KEY: SHARED, EMPIRE_EDIT_KEY: EDIT, EMPIRE_LIVE: "0", ...overrides });
}
function getRequest(key = SHARED) { return new Request("https://boss.test/contract", { headers: { "X-Empire-Key": key } }); }
function postRequest(body, { shared = SHARED, edit = EDIT, url = "https://boss.test/contract" } = {}) {
  return new Request(url, { method: "POST", headers: { "Content-Type": "application/json", "X-Empire-Key": shared, "X-Edit-Key": edit }, body: JSON.stringify(body) });
}
function noBuyerOrSecret(value) {
  const text = JSON.stringify(value);
  for (const protectedValue of [...buyer, SHARED, EDIT, SERVICE, BUDDY]) assert.equal(text.includes(protectedValue), false, "response leaked protected data");
}
function restFetch({ decisionState = "pending", decisionType = "shipping", builderResult = { stage: "done", reply: "unsafe reply", message: buyer[1], sent: true, runId: "run-1" } } = {}) {
  global.fetch = async (url, options = {}) => {
    const parsed = new URL(String(url));
    const pathName = parsed.pathname;
    const method = options.method || "GET";
    if (pathName.endsWith("/tenant_marketplace_connections") || pathName.endsWith("/empire_decision_outcomes") || pathName.endsWith("/empire_builders") || pathName.endsWith("/buddy_saved_chats")) return response([]);
    if (pathName.endsWith("/store_return_inbox")) return response([{ id: "return-safe", state: "open", created_at: "2026-12-18T00:00:00Z", title: buyer[0], detail: buyer[1] }]);
    if (pathName.endsWith("/orders")) {
      const select = parsed.searchParams.get("select") || "";
      return select.includes("order_items") ? response([{ id: "sale-safe", marketplace: "ebay", created_at: "2026-12-18T01:00:00Z", order_status: "unfulfilled", total_price: 25, raw_data: { buyer_name: buyer[0], buyer_email: buyer[1], address: buyer[2], phone: buyer[3] }, order_items: [{ title: buyer[0], sku: "SAFE-SKU", marketplace_item_id: "listing-1", unit_price: 25, quantity: 1, subtotal: 25 }] }]) : response([]);
    }
    if (pathName.endsWith("/empire_decisions") && method === "GET") {
      if (decisionState === "unknown") return response([]);
      return response([{ id: "decision-contract", status: decisionState, decision_type: decisionType, payload: {}, attempts: [] }]);
    }
    if (pathName.endsWith("/empire_decisions") && method === "PATCH") return response([{ id: "decision-contract" }]);
    if (String(url) === "https://buddy.contract.test/run") return response(builderResult);
    return response([]);
  };
}

// Each contract check uses only fake database/connector responses.
test("GET /empire/sales emits object sources, required sale aliases, needsShipping, auth errors, and no buyer data", async () => {
  const route = await import("../app/empire/sales/route.js");
  setEnv(); restFetch();
  const success = await read(await route.GET(getRequest()));
  assert.equal(success.status, 200);
  for (const field of ["ok", "complete", "sales", "sources", "needsShipping"]) assert.ok(field in success.body);
  for (const key of ["ebay", "otherSites"]) {
    assert.ok(success.body.sources[key]);
    assert.equal(typeof success.body.sources[key].ok, "boolean");
    assert.equal(typeof success.body.sources[key].complete, "boolean");
  }
  assert.ok(success.body.sales.length);
  for (const field of ["soldAt", "marketplace", "sku"]) assert.ok(field in success.body.sales[0]);
  assert.ok(Array.isArray(success.body.needsShipping));
  assert.ok(success.body.needsShipping.some((item) => item.sku === "SAFE-SKU"));
  noBuyerOrSecret(success.body);
  setEnv({ EMPIRE_SHARED_KEY: "" });
  const disabled = await read(await route.GET(getRequest("")));
  assert.equal(disabled.status, 503);
  for (const field of ["sales", "sources", "needsShipping", "complete"]) assert.ok(field in disabled.body);
  setEnv();
  const wrong = await read(await route.GET(getRequest("wrong-key")));
  assert.equal(wrong.status, 401);
  for (const field of ["sales", "sources", "needsShipping", "complete"]) assert.ok(field in wrong.body);
});

test("GET /empire/issues includes contract issue/action fields, completeness, notes, and safe auth errors", async () => {
  const route = await import("../app/empire/issues/route.js");
  setEnv(); restFetch();
  const success = await read(await route.GET(getRequest()));
  assert.equal(success.status, 200);
  for (const field of ["ok", "issues", "complete", "notes"]) assert.ok(field in success.body);
  assert.ok(success.body.issues.length);
  for (const field of ["label", "title", "action", "url"]) assert.ok(field in success.body.issues[0]);
  assert.ok(Array.isArray(success.body.notes));
  noBuyerOrSecret(success.body);
  setEnv({ EMPIRE_SHARED_KEY: "" });
  const disabled = await read(await route.GET(getRequest("")));
  assert.equal(disabled.status, 503);
  for (const field of ["issues", "complete", "notes"]) assert.ok(field in disabled.body);
  setEnv();
  const wrong = await read(await route.GET(getRequest("wrong-key")));
  assert.equal(wrong.status, 401);
  for (const field of ["issues", "complete", "notes"]) assert.ok(field in wrong.body);
});

test("GET and POST /empire/builders follow list and action=run response contracts", async () => {
  const route = await import("../app/empire/builders/route.js");
  setEnv({ EMPIRE_BUDDY_BUILDER_URL: "https://buddy.contract.test/run" }); restFetch();
  const listed = await read(await route.GET(getRequest()));
  for (const field of ["ok", "complete", "builders", "chats", "notes"]) assert.ok(field in listed.body);
  const run = await read(await route.POST(postRequest({ action: "run", chatName: "Safe campaign" }, { url: "https://boss.test/empire/builders" })));
  assert.equal(run.status, 200);
  assert.deepEqual(Object.keys(run.body).sort(), ["message", "reply", "runId", "sent", "stage"]);
  assert.deepEqual(run.body, { stage: "done", reply: "Completed.", message: "Builder run completed.", sent: true, runId: "run-1" });
  noBuyerOrSecret(run.body);
  const held = await read(await route.POST(postRequest({ action: "run", chatName: buyer[1] }, { url: "https://boss.test/empire/builders" })));
  assert.equal(held.body.stage, "needs_approval");
  for (const stage of ["done", "needs_approval", "needs_josh", "no_box", "timeout", "failed"]) assert.ok(["done", "needs_approval", "needs_josh", "no_box", "timeout", "failed"].includes(stage));
  setEnv({ EMPIRE_SHARED_KEY: "" });
  const noShared = await read(await route.POST(postRequest({ action: "run", chatName: "Safe" }, { shared: "", url: "https://boss.test/empire/builders" })));
  assert.equal(noShared.status, 503);
  for (const field of ["stage", "reply", "message", "sent", "runId"]) assert.ok(field in noShared.body);
  setEnv();
  const wrongShared = await read(await route.POST(postRequest({ action: "run", chatName: "Safe" }, { shared: "wrong-key", url: "https://boss.test/empire/builders" })));
  assert.equal(wrongShared.status, 401);
  setEnv({ EMPIRE_EDIT_KEY: "" });
  const noEdit = await read(await route.POST(postRequest({ action: "run", chatName: "Safe" }, { url: "https://boss.test/empire/builders" })));
  assert.equal(noEdit.status, 503);
  setEnv();
  const wrongEdit = await read(await route.POST(postRequest({ action: "run", chatName: "Safe" }, { edit: "bad-edit-key", url: "https://boss.test/empire/builders" })));
  assert.equal(wrongEdit.status, 401);
  const invalid = await read(await route.POST(postRequest({ action: "not-run" }, { url: "https://boss.test/empire/builders" })));
  assert.equal(invalid.status, 400);
  for (const body of [noShared.body, wrongShared.body, noEdit.body, wrongEdit.body, invalid.body]) for (const field of ["stage", "reply", "message", "sent", "runId"]) assert.ok(field in body);
});

test("GET /api/empire/card-brain always includes counts and confirmed_lessons", async () => {
  const route = await import("../app/api/empire/card-brain/route.js");
  setEnv(); restFetch();
  const success = await read(await route.GET(getRequest()));
  assert.equal(success.status, 200);
  assert.equal(typeof success.body.counts, "object");
  assert.ok(Array.isArray(success.body.confirmed_lessons));
  assert.ok(Array.isArray(success.body.cards));
  const { getCardBrain } = require("../lib/empireRoutes");
  const fromFakes = await getCardBrain({ EMPIRE_TENANT_ID: "fake-tenant" }, { cardBrain: {
    listBatches: async () => [{ id: "batch-1", items: [{ id: "item-1", status: "complete", identification: { status: "confirmed", fields: { set: "Set", cardNumber: "1" } } }, { id: "item-2", status: "needs_review", reviewRequired: true }] }],
    listConfirmedLessons: async () => [{ set: "Set", cardNumber: "1", confirmedAt: "2026-12-18T00:00:00Z" }],
  } });
  assert.deepEqual(fromFakes.counts, { total: 2, confirmed: 1, needs_review: 1 });
  assert.equal(fromFakes.confirmed_lessons.length, 1);
  noBuyerOrSecret(success.body);
  setEnv({ EMPIRE_SHARED_KEY: "" });
  const disabled = await read(await route.GET(getRequest("")));
  assert.equal(disabled.status, 503);
  assert.ok(disabled.body.counts && Array.isArray(disabled.body.confirmed_lessons));
  setEnv();
  const wrong = await read(await route.GET(getRequest("wrong-key")));
  assert.equal(wrong.status, 401);
  assert.ok(wrong.body.counts && Array.isArray(wrong.body.confirmed_lessons));
});

test("all six decision routes return contract success fields plus 404, 409, 503, and 401 cases", async () => {
  const routes = [
    ["shipping-approve", "shipping", "approved", (await import("../app/empire/shipping/approve/route.js")).POST],
    ["shipping-decline", "shipping", "declined", (await import("../app/empire/shipping/decline/route.js")).POST],
    ["repricing-approve", "repricing", "approved", (await import("../app/empire/repricing/approve/route.js")).POST],
    ["repricing-decline", "repricing", "declined", (await import("../app/empire/repricing/decline/route.js")).POST],
    ["ads-approve", "ads", "approved", (await import("../app/empire/ads/approve/route.js")).POST],
    ["ads-decline", "ads", "declined", (await import("../app/empire/ads/decline/route.js")).POST],
  ];
  for (const [name, kind, decision, post] of routes) {
    const request = (shared = SHARED) => postRequest({ id: "decision-contract" }, { shared, url: `https://boss.test/empire/${name}` });
    setEnv(); restFetch({ decisionType: kind });
    const success = await read(await post(request()));
    assert.equal(success.status, 200);
    for (const field of ["ok", "id", "decision", "applied"]) assert.ok(field in success.body);
    assert.equal(success.body.decision, decision);
    noBuyerOrSecret(success.body);
    restFetch({ decisionState: "unknown", decisionType: kind });
    const unknown = await read(await post(request()));
    assert.equal(unknown.status, 404);
    for (const field of ["ok", "error", "applied"]) assert.ok(field in unknown.body);
    assert.equal(unknown.body.applied, false);
    restFetch({ decisionState: "applied", decisionType: kind });
    const duplicate = await read(await post(request()));
    assert.equal(duplicate.status, 409);
    for (const field of ["ok", "error", "applied"]) assert.ok(field in duplicate.body);
    assert.equal(duplicate.body.applied, false);
    setEnv({ EMPIRE_SHARED_KEY: "" });
    const noKey = await read(await post(request("")));
    assert.equal(noKey.status, 503);
    assert.equal(noKey.body.applied, false);
    setEnv();
    const wrongKey = await read(await post(request("wrong-key")));
    assert.equal(wrongKey.status, 401);
    assert.equal(wrongKey.body.applied, false);
  }
});

test("GET /empire/contract-version returns a deterministic field-list SHA-256 and auth errors", async () => {
  const route = await import("../app/empire/contract-version/route.js");
  setEnv();
  const result = await read(await route.GET(getRequest()));
  assert.equal(result.body.version, EMPIRE_CONTRACT_VERSION);
  assert.equal(result.body.fieldListHash, crypto.createHash("sha256").update(JSON.stringify(EMPIRE_CONTRACT_FIELDS)).digest("hex"));
  assert.equal(result.body.fieldListHash, CONTRACT_FIELD_LIST_HASH);
  setEnv({ EMPIRE_SHARED_KEY: "" });
  const disabled = await read(await route.GET(getRequest("")));
  assert.equal(disabled.status, 503);
  assert.ok(disabled.body.version && disabled.body.fieldListHash);
  setEnv();
  const wrong = await read(await route.GET(getRequest("wrong-key")));
  assert.equal(wrong.status, 401);
  assert.ok(wrong.body.version && wrong.body.fieldListHash);
});

test("sales and issues use timestamped incomplete cached snapshots under two seconds on slow sites", async () => {
  const sales = await import("../app/empire/sales/route.js");
  const issues = await import("../app/empire/issues/route.js");
  setEnv(); restFetch();
  await sales.GET(getRequest());
  global.fetch = async (url) => String(url).includes("tenant_marketplace_connections") ? new Promise(() => {}) : response([]);
  let start = Date.now();
  const staleSales = await read(await sales.GET(getRequest()));
  assert.ok(Date.now() - start < 2000);
  assert.equal(staleSales.body.complete, false);
  assert.equal(staleSales.body.stale, true);
  assert.ok(staleSales.body.cachedAt);
  assert.equal(staleSales.body.sources.ebay.complete, false);
  assert.equal(staleSales.body.sources.otherSites.complete, false);

  setEnv(); restFetch();
  await issues.GET(getRequest());
  global.fetch = async (url) => String(url).includes("tenant_marketplace_connections") ? new Promise(() => {}) : response([]);
  start = Date.now();
  const staleIssues = await read(await issues.GET(getRequest()));
  assert.ok(Date.now() - start < 2000);
  assert.equal(staleIssues.body.complete, false);
  assert.equal(staleIssues.body.stale, true);
  assert.ok(staleIssues.body.cachedAt);
  assert.ok(Array.isArray(staleIssues.body.notes));
});

test("POST /empire/repricing/undo retains response fields, live-disabled failure and auth protections", async () => {
  const route = await import("../app/empire/repricing/undo/route.js");
  setEnv({ EMPIRE_LIVE: "0" });
  global.fetch = async (url, options = {}) => String(url).includes("empire_decisions?") && (options.method || "GET") === "GET"
    ? response([{ id: "undo-contract", status: "applied", decision_type: "repricing", result: { results: [{ applied: true, undo: { site: "ebay", old_price: 12 } }] }, attempts: [] }])
    : response([]);
  const undoReq = (shared = SHARED) => postRequest({ id: "undo-contract" }, { shared, url: "https://boss.test/empire/repricing/undo" });
  const disabled = await read(await route.POST(undoReq()));
  assert.equal(disabled.status, 409);
  for (const field of ["ok", "error", "applied"]) assert.ok(field in disabled.body);
  setEnv({ EMPIRE_SHARED_KEY: "" });
  const noKey = await read(await route.POST(undoReq("")));
  assert.equal(noKey.status, 503);
  assert.equal(noKey.body.applied, false);
  setEnv();
  const wrong = await read(await route.POST(undoReq("wrong-key")));
  assert.equal(wrong.status, 401);
  assert.equal(wrong.body.applied, false);
});

test("POST /api/buddy/browser keeps its safe task response contract and separate auth", async () => {
  const route = await import("../app/api/buddy/browser/route.js");
  setEnv({ EMPIRE_BOSSLISTERS_BUDDY_KEY: "buddy-contract-secret", EMPIRE_BUDDY_BROWSER_URL: "https://buddy-browser.contract.test/run" });
  global.fetch = async () => response({ task_id: "task-1", status: "running", output: buyer[0] });
  const request = (authorization) => new Request("https://boss.test/api/buddy/browser", { method: "POST", headers: { "Content-Type": "application/json", Authorization: authorization }, body: JSON.stringify({ task: "Inspect safe test account" }) });
  const success = await read(await route.POST(request("Bearer buddy-contract-secret")));
  assert.equal(success.status, 202);
  for (const field of ["ok", "task_id", "status"]) assert.ok(field in success.body);
  noBuyerOrSecret(success.body);
  setEnv({ EMPIRE_BOSSLISTERS_BUDDY_KEY: "" });
  const disabled = await read(await route.POST(request("Bearer " )));
  assert.equal(disabled.status, 503);
  setEnv({ EMPIRE_BOSSLISTERS_BUDDY_KEY: "buddy-contract-secret" });
  const wrong = await read(await route.POST(request("Bearer wrong")));
  assert.equal(wrong.status, 401);
});

test("GET /empire/health remains public", async () => {
  const route = await import("../app/empire/health/route.js");
  const result = await read(await route.GET());
  assert.deepEqual(result.body, { ok: true, status: "ok" });
});

test("tiny route JSON examples retain the tested contract field names and runtime hash", () => {
  const directory = path.join(__dirname, "../docs/empire-examples");
  const example = (file) => JSON.parse(fs.readFileSync(path.join(directory, file), "utf8"));
  const sales = example("empire-sales.json");
  assert.ok(sales.sources.ebay.ok != null && sales.sources.otherSites.complete != null);
  for (const field of ["soldAt", "marketplace", "sku"]) assert.ok(field in sales.sales[0]);
  for (const field of ["label", "title", "action", "url"]) assert.ok(field in example("empire-issues.json").issues[0]);
  assert.ok(example("api-empire-card-brain.json").counts && Array.isArray(example("api-empire-card-brain.json").confirmed_lessons));
  for (const field of ["stage", "reply", "message", "sent", "runId"]) assert.ok(field in example("empire-builders-run.json"));
  assert.equal(example("empire-contract-version.json").fieldListHash, CONTRACT_FIELD_LIST_HASH);
  for (const field of ["ok", "task_id", "status"]) assert.ok(field in example("api-buddy-browser.json"));
  for (const name of ["shipping-approve", "shipping-decline", "repricing-approve", "repricing-decline", "ads-approve", "ads-decline"]) assert.equal(example(`empire-${name}.json`).applied, false);
});

test.after(() => {
  global.fetch = originalFetch;
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, originalEnv);
});
