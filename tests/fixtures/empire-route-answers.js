const SERVICE = "fixture-supabase-key-never-returned";
const SHARED = "fixture-empire-key-never-returned";
const EDIT = "fixture-edit-key-never-returned";
const BUDDY = "fixture-buddy-key-never-returned";
const TENANT = "contract-fixture-tenant";
const FIXED_COMMIT = "abcdef1234567";

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
async function bodyOf(response) { return response.json(); }

async function callPagesApi(handler, url, init = {}) {
  const request = new Request(url, init);
  const req = { method: request.method, headers: Object.fromEntries(request.headers), body: init.body ? JSON.parse(init.body) : {}, query: Object.fromEntries(new URL(url).searchParams), url };
  let statusCode = 200;
  let body = null;
  const headers = {};
  const res = {
    setHeader(name, value) { headers[name] = value; return this; },
    status(code) { statusCode = code; return this; },
    json(value) { body = value; return this; },
    redirect(code, target) { statusCode = code; headers.Location = target; return this; },
  };
  await handler(req, res);
  return new Response(JSON.stringify(body), { status: statusCode, headers: { "Content-Type": "application/json", ...headers } });
}

async function captureEmpireRouteAnswers() {
  const envBefore = { ...process.env };
  const oldFetch = global.fetch;
  const oldNow = Date.now;
  Date.now = () => Date.parse("2026-12-18T12:00:00.000Z");
  const cardBrain = require("../../lib/cardBrainBatch");
  const originalListBatches = cardBrain.listBatches;
  const originalListLessons = cardBrain.listConfirmedLessons;
  let activeDecisionType = "shipping";
  let activeDecisionStatus = "pending";
  let builderAction = "run";

  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, {
    SUPABASE_URL: "https://supabase.contract.fixture",
    SUPABASE_SERVICE_ROLE_KEY: SERVICE,
    EMPIRE_TENANT_ID: TENANT,
    EMPIRE_SHARED_KEY: SHARED,
    EMPIRE_EDIT_KEY: EDIT,
    EMPIRE_LIVE: "0",
    EMPIRE_BOSSLISTERS_BUDDY_KEY: BUDDY,
    EMPIRE_BUDDY_BUILDER_URL: "https://buddy.contract.fixture/builders",
    EMPIRE_BUDDY_BROWSER_URL: "https://buddy.contract.fixture/browser",
    BOSSLISTERS_COMMIT_ID: FIXED_COMMIT,
  });

  cardBrain.listBatches = async () => [{ id: "batch-fixture", items: [{ id: "item-fixture", status: "complete", identification: { status: "confirmed", fields: { set: "Example Set", cardNumber: "007" } } }] }];
  cardBrain.listConfirmedLessons = async () => [{ text: "Check the set symbol before pricing a card." }];

  global.fetch = async (url, options = {}) => {
    const value = String(url);
    const parsed = new URL(value);
    if (parsed.hostname === "buddy.contract.fixture" && parsed.pathname === "/builders") {
      const body = JSON.parse(options.body || "{}");
      builderAction = body.action;
      if (body.action === "resume") return json({ ok: true, stage: "done", builderOk: true, chat: { id: "chat-fixture", name: "Arena builder" }, reply: "The safe fixture response is ready.", message: "Builder fixture complete.", sent: false, runId: body.runId });
      return json({ ok: true, stage: "done", builderOk: true, chat: { id: "chat-fixture", name: "Arena builder" }, reply: "A safe fixture reply.", message: "Builder fixture complete.", sent: true, runId: "run-fixture-1" });
    }
    if (parsed.hostname === "buddy.contract.fixture" && parsed.pathname === "/browser") return json({ ok: true, runId: "buddy-run-fixture-1" });

    const pathname = parsed.pathname;
    const method = options.method || "GET";
    if (pathname.endsWith("/tenant_marketplace_connections")) return json([]);
    if (pathname.endsWith("/empire_decision_outcomes")) return json([]);
    if (pathname.endsWith("/empire_builders")) return json([]);
    if (pathname.endsWith("/buddy_saved_chats")) return json([{ id: "chat-fixture", title: "Arena builder", account: "Arena profile" }]);
    if (pathname.endsWith("/store_return_inbox")) return json([{ id: "return-fixture-1", state: "open", kind: "return", created_at: "2026-12-18T10:00:00Z", raw_data: { deadline_at: "2026-12-21T00:00:00Z" } }]);
    if (pathname.endsWith("/orders")) {
      const select = parsed.searchParams.get("select") || "";
      if (select.includes("order_items")) return json([{
        id: "sale-fixture-1", marketplace_order_id: "order-fixture-1", marketplace: "ebay", created_at: "2026-12-18T12:00:00Z", order_status: "unfulfilled", total_price: 84,
        raw_data: { ship_by: "2026-12-20T00:00:00Z", marketplace_fee: 11.2, shipping_cost: 9.5 },
        order_items: [{ title: "Vintage oak bookshelf", sku: "BL-FIXTURE-01", marketplace_item_id: "listing-fixture-1", unit_price: 84, quantity: 1, subtotal: 84 }],
      }]);
      return json([{ id: "issue-order-fixture", marketplace: "ebay", order_status: "unfulfilled", raw_data: { ship_by: "2026-12-20T00:00:00Z" } }]);
    }
    if (pathname.endsWith("/empire_decisions") && method === "GET") {
      if (activeDecisionStatus === "missing") return json([]);
      return json([{ id: "decision-fixture-1", status: activeDecisionStatus, decision_type: activeDecisionType, payload: {}, attempts: [], result: { results: [] } }]);
    }
    if (pathname.endsWith("/empire_decisions") && method === "PATCH") return json([{ id: "decision-fixture-1" }]);
    return json([]);
  };

  const getRequest = (url) => new Request(`https://boss.contract.fixture${url}`, { headers: { "X-Empire-Key": SHARED } });
  const postRequest = (url, data) => new Request(`https://boss.contract.fixture${url}`, {
    method: "POST", headers: { "Content-Type": "application/json", "X-Empire-Key": SHARED, "X-Edit-Key": EDIT }, body: JSON.stringify(data),
  });
  const results = {};
  try {
    const sales = await import("../../app/empire/sales/route.js");
    const issues = await import("../../app/empire/issues/route.js");
    const builders = await import("../../app/empire/builders/route.js");
    const card = await import("../../pages/api/empire/card-brain.js");
    const contract = await import("../../app/empire/contract-version/route.js");
    const health = await import("../../app/empire/health/route.js");
    const buddy = await import("../../pages/api/buddy/browser.js");

    results["empire-sales.json"] = await bodyOf(await sales.GET(getRequest("/empire/sales")));
    results["empire-issues.json"] = await bodyOf(await issues.GET(getRequest("/empire/issues")));
    results["empire-builders-get.json"] = await bodyOf(await builders.GET(getRequest("/empire/builders")));
    const runRequest = { action: "run", chatName: "Arena builder", prompt: "Summarize the safe fixture." , approved: false };
    results["empire-builders-run-request.json"] = runRequest;
    results["empire-builders-run.json"] = await bodyOf(await builders.POST(postRequest("/empire/builders", runRequest)));
    const resumeRequest = { action: "resume", runId: "run-fixture-1" };
    results["empire-builders-resume-request.json"] = resumeRequest;
    results["empire-builders-resume.json"] = await bodyOf(await builders.POST(postRequest("/empire/builders", resumeRequest)));
    results["api-empire-card-brain.json"] = await bodyOf(await callPagesApi(card.default, "https://boss.contract.fixture/api/empire/card-brain", { headers: { "X-Empire-Key": SHARED } }));
    results["empire-contract-version.json"] = await bodyOf(await contract.GET(getRequest("/empire/contract-version")));
    results["empire-health.json"] = await bodyOf(await health.GET());
    const buddyRequestBody = { action: "run-task", task: "Read the safe fixture page." };
    results["api-buddy-browser-request.json"] = buddyRequestBody;
    results["api-buddy-browser.json"] = await bodyOf(await callPagesApi(buddy.default, "https://boss.contract.fixture/api/buddy/browser", {
      method: "POST", headers: { Authorization: `Bearer ${BUDDY}`, "Content-Type": "application/json" }, body: JSON.stringify(buddyRequestBody),
    }));

    results["empire-decision-request.json"] = { id: "decision-fixture-1" };
    const decisionPaths = [
      ["shipping", "approve", "empire-shipping-approve.json"], ["shipping", "decline", "empire-shipping-decline.json"],
      ["repricing", "approve", "empire-repricing-approve.json"], ["repricing", "decline", "empire-repricing-decline.json"],
      ["ads", "approve", "empire-ads-approve.json"], ["ads", "decline", "empire-ads-decline.json"],
    ];
    for (const [kind, action, file] of decisionPaths) {
      activeDecisionType = kind;
      activeDecisionStatus = "pending";
      const route = await import(`../../app/empire/${kind}/${action}/route.js`);
      results[file] = await bodyOf(await route.POST(postRequest(`/empire/${kind}/${action}`, { id: "decision-fixture-1" })));
    }
    const undoRoute = await import("../../app/empire/repricing/undo/route.js");
    results["empire-repricing-undo.json"] = await bodyOf(await undoRoute.POST(postRequest("/empire/repricing/undo", { id: "decision-fixture-1" })));
    return results;
  } finally {
    global.fetch = oldFetch;
    Date.now = oldNow;
    cardBrain.listBatches = originalListBatches;
    cardBrain.listConfirmedLessons = originalListLessons;
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, envBefore);
    void builderAction;
  }
}

module.exports = { captureEmpireRouteAnswers, FIXED_COMMIT };
