const test = require("node:test");
const assert = require("node:assert/strict");
const { handleDecisionRequest, handleUndoRequest } = require("../lib/empireRoutes");

const env = {
  SUPABASE_URL: "https://db.test",
  SUPABASE_SERVICE_ROLE_KEY: "service-key-not-returned",
  EMPIRE_TENANT_ID: "tenant-test",
  EMPIRE_SHARED_KEY: "shared-key-not-returned",
  EMPIRE_EDIT_KEY: "edit-key-not-returned",
  EMPIRE_LIVE: "1",
};
function req(body, { shared = true, edit = true } = {}) {
  const headers = { "content-type": "application/json" };
  if (shared) headers["X-Empire-Key"] = env.EMPIRE_SHARED_KEY;
  if (edit) headers["X-Edit-Key"] = env.EMPIRE_EDIT_KEY;
  return new Request("https://boss.test/empire/repricing/approve", { method: "POST", headers, body: JSON.stringify(body) });
}
function json(data, status = 200) { return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } }); }
function fakeDb(initial) {
  const state = { ...initial, attempts: initial.attempts || [], undo_status: initial.undo_status || null };
  const calls = [];
  const fetch = async (url, options = {}) => {
    const u = new URL(String(url));
    const path = u.pathname;
    const method = options.method || "GET";
    calls.push({ path, method, body: options.body ? JSON.parse(options.body) : null });
    if (path.endsWith("/empire_decisions") && method === "GET") return json([{
      id: state.id, status: state.status, decision_type: state.decision_type,
      payload: state.payload, result: state.result, attempts: state.attempts, undo_status: state.undo_status,
    }]);
    if (path.endsWith("/empire_decisions") && method === "PATCH") {
      const params = u.searchParams;
      if (params.get("status") === "eq.pending" && state.status !== "pending") return json([]);
      if (params.get("status") === "eq.applied" && state.status !== "applied") return json([]);
      if (params.get("undo_status") === "is.null" && state.undo_status !== null) return json([]);
      if (params.get("undo_status") === "eq.undoing" && state.undo_status !== "undoing") return json([]);
      Object.assign(state, calls.at(-1).body);
      if (params.has("select")) return json([{ id: state.id }]);
      return json([]);
    }
    if (path.endsWith("/empire_decision_outcomes") && method === "POST") return json([], 201);
    return json({ message: "unknown test request" }, 404);
  };
  return { state, calls, fetch };
}

// Live approve, at-most-once behavior, persisted attempt result, and undo all
// use a fake channel adapter. These tests never call a marketplace endpoint.
test("live repricing applies exactly once through the fake connector and restores the saved old price", async () => {
  const db = fakeDb({ id: "decision-1", status: "pending", decision_type: "repricing", payload: { site: "etsy", sku: "sku-1", listing_id: "listing-1", new_price: 24 } });
  const restoreFetch = global.fetch;
  global.fetch = db.fetch;
  let applyCalls = 0;
  let undoCalls = 0;
  const applyDecision = async ({ kind, proposal }) => {
    applyCalls += 1;
    assert.equal(kind, "repricing");
    assert.equal(proposal.sku, "sku-1");
    return { applied: true, results: [{ site: "etsy", applied: true, old_price: 16, new_price: 24, listing_id: "listing-1", sku: "sku-1", undo: { site: "etsy", listing_id: "listing-1", old_price: 16 } }] };
  };
  const undoPrice = async ({ undo }) => {
    undoCalls += 1;
    assert.equal(undo.old_price, 16);
    return { applied: true };
  };
  try {
    const approved = await handleDecisionRequest(req({ id: "decision-1" }), "repricing", "approve", env, { applyDecision });
    assert.equal(approved.status, 200);
    assert.equal(approved.body.applied, true);
    assert.equal(applyCalls, 1);
    assert.equal(db.state.status, "applied");
    assert.ok(db.state.attempts.some((attempt) => attempt.result === "applied"));
    assert.equal(db.calls.some((call) => call.path.endsWith("/empire_decision_outcomes")), true);

    const repeated = await handleDecisionRequest(req({ id: "decision-1" }), "repricing", "approve", env, { applyDecision });
    assert.equal(repeated.status, 409);
    assert.equal(applyCalls, 1);

    const undone = await handleUndoRequest(req({ id: "decision-1" }), env, { undoPrice });
    assert.equal(undone.status, 200);
    assert.equal(undone.body.applied, true);
    assert.equal(undoCalls, 1);
    assert.equal(db.state.undo_status, "undone");

    const repeatedUndo = await handleUndoRequest(req({ id: "decision-1" }), env, { undoPrice });
    assert.equal(repeatedUndo.status, 409);
    assert.equal(undoCalls, 1);
    const output = JSON.stringify({ approved, repeated, undone, repeatedUndo, attempts: db.state.attempts });
    for (const secret of [env.EMPIRE_SHARED_KEY, env.EMPIRE_EDIT_KEY, env.SUPABASE_SERVICE_ROLE_KEY]) assert.equal(output.includes(secret), false);
  } finally { global.fetch = restoreFetch; }
});

test("approve with live mode off records an unapplied attempt and never calls the connector", async () => {
  const db = fakeDb({ id: "decision-off", status: "pending", decision_type: "repricing", payload: { site: "etsy" } });
  const restoreFetch = global.fetch;
  global.fetch = db.fetch;
  let applyCalls = 0;
  try {
    const result = await handleDecisionRequest(req({ id: "decision-off" }), "repricing", "approve", { ...env, EMPIRE_LIVE: "0" }, { applyDecision: async () => { applyCalls += 1; return { applied: true, results: [] }; } });
    assert.equal(result.status, 200);
    assert.equal(result.body.applied, false);
    assert.equal(applyCalls, 0);
    assert.equal(db.state.status, "approved");
    assert.equal(db.state.attempts.at(-1).result, "live_disabled");
  } finally { global.fetch = restoreFetch; }
});

test("approve without the edit key cannot read or call the fake connector", async () => {
  const restoreFetch = global.fetch;
  let fetchCalls = 0; let applyCalls = 0;
  global.fetch = async () => { fetchCalls += 1; return json([]); };
  try {
    const result = await handleDecisionRequest(req({ id: "decision-no-edit" }, { edit: false }), "repricing", "approve", env, { applyDecision: async () => { applyCalls += 1; return { applied: true }; } });
    assert.equal(result.status, 401);
    assert.equal(result.body.applied, false);
    assert.equal(fetchCalls, 0);
    assert.equal(applyCalls, 0);
    const wrongKeyRequest = new Request("https://boss.test/empire/repricing/approve", {
      method: "POST",
      headers: { "content-type": "application/json", "X-Empire-Key": env.EMPIRE_SHARED_KEY, "X-Edit-Key": "wrong-edit-key" },
      body: JSON.stringify({ id: "decision-no-edit" }),
    });
    const wrong = await handleDecisionRequest(wrongKeyRequest, "repricing", "approve", env, { applyDecision: async () => { applyCalls += 1; return { applied: true }; } });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.body.applied, false);
    assert.equal(fetchCalls, 0);
    assert.equal(applyCalls, 0);
  } finally { global.fetch = restoreFetch; }
});

test("decline records the attempt and never invokes a live connector", async () => {
  const db = fakeDb({ id: "decision-decline", status: "pending", decision_type: "shipping", payload: { site: "ebay" } });
  const restoreFetch = global.fetch;
  global.fetch = db.fetch;
  let applyCalls = 0;
  try {
    const result = await handleDecisionRequest(req({ id: "decision-decline" }), "shipping", "decline", env, { applyDecision: async () => { applyCalls += 1; return { applied: true }; } });
    assert.equal(result.status, 200);
    assert.equal(result.body.applied, false);
    assert.equal(applyCalls, 0);
    assert.equal(db.state.status, "declined");
    assert.equal(db.state.attempts.at(-1).result, "declined");
  } finally { global.fetch = restoreFetch; }
});

test("live shipping and ads decisions each apply at most once through fake connectors", async () => {
  for (const kind of ["shipping", "ads"]) {
    const db = fakeDb({ id: `decision-${kind}`, status: "pending", decision_type: kind, payload: { site: "ebay" } });
    const restoreFetch = global.fetch;
    global.fetch = db.fetch;
    let applies = 0;
    const fakeConnectorAction = async ({ kind: actionKind }) => {
      applies += 1;
      assert.equal(actionKind, kind);
      return { applied: true, results: [{ site: "ebay", applied: true }] };
    };
    try {
      const first = await handleDecisionRequest(req({ id: `decision-${kind}` }), kind, "approve", env, { applyDecision: fakeConnectorAction });
      assert.equal(first.status, 200);
      assert.equal(first.body.applied, true);
      assert.equal(applies, 1);
      const duplicate = await handleDecisionRequest(req({ id: `decision-${kind}` }), kind, "approve", env, { applyDecision: fakeConnectorAction });
      assert.equal(duplicate.status, 409);
      assert.equal(applies, 1);
      assert.equal(db.state.status, "applied");
    } finally { global.fetch = restoreFetch; }
  }
});
