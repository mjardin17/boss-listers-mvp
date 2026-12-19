const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { EMPIRE_CONTRACT_FIELDS, CONTRACT_FIELD_LIST_HASH, EMPIRE_CONTRACT_VERSION, contractVersion } = require("../lib/empireContract");
const { checkEmpireContractExamples } = require("../lib/empireContractSelfCheck");
const { captureEmpireRouteAnswers } = require("./fixtures/empire-route-answers");

const EXPECTED_HASH = "cb90acbeaa6d1ca5e6962dd3d33cc84a690dead5189279daed39b7ea49230276";
const EXAMPLES = path.join(__dirname, "../docs/empire-examples");
const files = (prefix) => fs.readdirSync(EXAMPLES).filter((name) => name.startsWith(prefix) && name.endsWith(".json"));
const readExample = (name) => JSON.parse(fs.readFileSync(path.join(EXAMPLES, name), "utf8"));
const SHARED = "fixture-empire-key-never-returned";
const EDIT = "fixture-edit-key-never-returned";
const SERVICE = "fixture-supabase-key-never-returned";

function request(url, { shared = SHARED, edit = EDIT, body = { id: "decision-id" } } = {}) {
  return new Request(`https://boss.contract.test${url}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Empire-Key": shared, "X-Edit-Key": edit },
    body: JSON.stringify(body),
  });
}
async function parse(response) { return { status: response.status, body: await response.json() }; }

test("canonical field list is the exact sorted 63-field Empire OS list and hash", () => {
  assert.equal(EMPIRE_CONTRACT_FIELDS.length, 63);
  assert.deepEqual([...EMPIRE_CONTRACT_FIELDS].sort(), [...EMPIRE_CONTRACT_FIELDS]);
  assert.equal(CONTRACT_FIELD_LIST_HASH, EXPECTED_HASH);
  assert.equal(crypto.createHash("sha256").update(JSON.stringify(EMPIRE_CONTRACT_FIELDS), "utf8").digest("hex"), EXPECTED_HASH);
  assert.equal(EMPIRE_CONTRACT_VERSION, "2026-12-19.1");
  const response = contractVersion({ BOSSLISTERS_COMMIT_ID: "0123456789abcdef" });
  assert.equal(response.hash, EXPECTED_HASH);
  assert.equal(response.commitId, "0123456789abcdef");
  assert.deepEqual(response.fields, EMPIRE_CONTRACT_FIELDS);
});

test("fake connector fixture runs every route and examples remain byte-for-byte derived from route answers", async () => {
  const answers = await captureEmpireRouteAnswers();
  assert.equal(Object.keys(answers).length, 20);
  for (const [filename, answer] of Object.entries(answers)) assert.deepEqual(readExample(filename), answer, `${filename} drifted from route answer fixture`);

  const sales = answers["empire-sales.json"];
  assert.ok(sales.sources && !Array.isArray(sales.sources));
  for (const source of Object.values(sales.sources)) {
    for (const field of ["ok", "count", "error"]) assert.ok(Object.hasOwn(source, field));
    assert.equal(Object.hasOwn(source, "complete"), false);
  }
  for (const field of ["id", "sku", "title", "marketplace", "price", "fee", "shipping", "sold_at", "ship_by", "shipped"]) assert.ok(Object.hasOwn(sales.sales[0], field));
  const issues = answers["empire-issues.json"];
  for (const field of ["ok", "issues", "complete", "notes"]) assert.ok(Object.hasOwn(issues, field));
  for (const field of ["id", "label", "title", "deadline", "action", "url"]) assert.ok(Object.hasOwn(issues.issues[0], field));
  assert.ok(issues.issues.every((issue) => issue.url.startsWith("https://")));

  const builders = answers["empire-builders-get.json"];
  assert.ok(builders.ok && Array.isArray(builders.chats));
  for (const field of ["id", "name", "account"]) assert.ok(Object.hasOwn(builders.chats[0], field));
  const run = answers["empire-builders-run.json"];
  for (const field of ["ok", "builderOk", "chat", "message", "prompt", "reply", "runId", "sent", "stage"]) assert.ok(Object.hasOwn(run, field));
  for (const field of ["id", "name"]) assert.ok(Object.hasOwn(run.chat, field));
  const resume = answers["empire-builders-resume.json"];
  assert.equal(resume.runId, run.runId);
  assert.equal(resume.sent, false);
  assert.equal(answers["api-buddy-browser.json"].ok, true);
  assert.ok(answers["api-buddy-browser.json"].runId);
  assert.ok(answers["api-empire-card-brain.json"].counts);
  assert.ok(answers["api-empire-card-brain.json"].confirmed_lessons[0].text);

  for (const filename of Object.keys(answers)) {
    const serialized = JSON.stringify(answers[filename]);
    for (const secret of [SHARED, EDIT, SERVICE, "fixture-buddy-key-never-returned"]) assert.equal(serialized.includes(secret), false, `${filename} leaked fixture secret`);
    for (const privateValue of ["buyer@example.invalid", "55 Buyer Road", "617-555-0177"]) assert.equal(serialized.includes(privateValue), false, `${filename} leaked buyer info`);
  }
});

test("sales days query accepts 1–90 and rejects values outside the contract without an upstream call", async () => {
  const route = await import("../app/empire/sales/route.js");
  const oldEnv = { ...process.env };
  const oldFetch = global.fetch;
  const requested = [];
  Object.assign(process.env, { SUPABASE_URL: "https://supabase.contract.test", SUPABASE_SERVICE_ROLE_KEY: SERVICE, EMPIRE_TENANT_ID: "fixture-tenant", EMPIRE_SHARED_KEY: SHARED });
  global.fetch = async (url) => { requested.push(String(url)); return new Response("[]", { status: 200 }); };
  try {
    const good = await parse(await route.GET(new Request("https://boss.test/empire/sales?days=90", { headers: { "X-Empire-Key": SHARED } })));
    assert.equal(good.status, 200);
    assert.ok(requested.some((url) => url.includes("created_at=gte.")));
    requested.length = 0;
    const bad = await parse(await route.GET(new Request("https://boss.test/empire/sales?days=0", { headers: { "X-Empire-Key": SHARED } })));
    assert.equal(bad.status, 400);
    assert.equal(requested.length, 0);
  } finally {
    global.fetch = oldFetch;
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, oldEnv);
  }
});

test("contract-version endpoint publishes required version, commit, exact fields/hash and auth status shapes", async () => {
  const route = await import("../app/empire/contract-version/route.js");
  const old = { ...process.env };
  process.env.EMPIRE_SHARED_KEY = SHARED;
  process.env.BOSSLISTERS_COMMIT_ID = "0123456789abcdef";
  try {
    const success = await parse(await route.GET(new Request("https://boss.test/empire/contract-version", { headers: { "X-Empire-Key": SHARED } })));
    assert.equal(success.status, 200);
    assert.equal(success.body.version, "2026-12-19.1");
    assert.equal(success.body.commitId, "0123456789abcdef");
    assert.equal(success.body.hash, EXPECTED_HASH);
    assert.deepEqual(success.body.fields, EMPIRE_CONTRACT_FIELDS);

    delete process.env.EMPIRE_SHARED_KEY;
    const missing = await parse(await route.GET(new Request("https://boss.test/empire/contract-version")));
    assert.equal(missing.status, 503);
    assert.equal(missing.body.hash, EXPECTED_HASH);
    process.env.EMPIRE_SHARED_KEY = SHARED;
    const wrong = await parse(await route.GET(new Request("https://boss.test/empire/contract-version", { headers: { "X-Empire-Key": "wrong" } })));
    assert.equal(wrong.status, 401);
  } finally {
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, old);
  }
});

test("read and builder routes fail closed with 503/401 without losing their contract fields", async () => {
  const oldEnv = { ...process.env };
  const shared = "route-auth-fixture-key";
  Object.assign(process.env, { EMPIRE_SHARED_KEY: shared, EMPIRE_TENANT_ID: "fixture-tenant" });
  const get = (pathName, key) => new Request(`https://boss.test${pathName}`, { headers: key == null ? {} : { "X-Empire-Key": key } });
  const post = (pathName, key, body) => new Request(`https://boss.test${pathName}`, { method: "POST", headers: { "Content-Type": "application/json", ...(key == null ? {} : { "X-Empire-Key": key }) }, body: JSON.stringify(body) });
  try {
    const sales = await import("../app/empire/sales/route.js");
    const issues = await import("../app/empire/issues/route.js");
    const builders = await import("../app/empire/builders/route.js");
    const cardBrain = await import("../app/api/empire/card-brain/route.js");
    const readCases = [
      [sales.GET, "/empire/sales", ["sales", "sources", "needsShipping"]],
      [issues.GET, "/empire/issues", ["issues", "complete", "notes"]],
      [builders.GET, "/empire/builders", ["chats"]],
      [cardBrain.GET, "/api/empire/card-brain", ["counts", "confirmed_lessons"]],
    ];
    for (const [handler, pathName, fields] of readCases) {
      delete process.env.EMPIRE_SHARED_KEY;
      const disabled = await parse(await handler(get(pathName)));
      assert.equal(disabled.status, 503);
      assert.equal(disabled.body.ok, false);
      assert.ok(disabled.body.error);
      for (const field of fields) assert.ok(Object.hasOwn(disabled.body, field));
      process.env.EMPIRE_SHARED_KEY = shared;
      const wrong = await parse(await handler(get(pathName, "wrong-key")));
      assert.equal(wrong.status, 401);
      assert.equal(wrong.body.ok, false);
      assert.ok(wrong.body.error);
      for (const field of fields) assert.ok(Object.hasOwn(wrong.body, field));
    }
    delete process.env.EMPIRE_SHARED_KEY;
    const builderDisabled = await parse(await builders.POST(post("/empire/builders", null, { action: "run", chatName: "Safe", prompt: "Read safe text." })));
    assert.equal(builderDisabled.status, 503);
    for (const field of ["ok", "builderOk", "stage", "chat", "prompt", "reply", "message", "sent", "runId", "error"]) assert.ok(Object.hasOwn(builderDisabled.body, field));
    process.env.EMPIRE_SHARED_KEY = shared;
    const builderWrong = await parse(await builders.POST(post("/empire/builders", "wrong-key", { action: "run", chatName: "Safe", prompt: "Read safe text." })));
    assert.equal(builderWrong.status, 401);
    assert.ok(builderWrong.body.error);
  } finally {
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, oldEnv);
  }
});

test("all six decision routes preserve exact decision/status fields, 503/401/404/409 errors, and never touch live sites", async () => {
  const routes = [
    ["shipping", "approve"], ["shipping", "decline"], ["repricing", "approve"],
    ["repricing", "decline"], ["ads", "approve"], ["ads", "decline"],
  ];
  const originalFetch = global.fetch;
  const oldEnv = { ...process.env };
  let decisionStatus = "pending";
  let currentKind = "shipping";
  global.fetch = async (url, options = {}) => {
    const parsed = new URL(String(url));
    if (parsed.pathname.endsWith("/empire_decisions") && (options.method || "GET") === "GET") {
      if (decisionStatus === "missing") return new Response("[]");
      return new Response(JSON.stringify([{ id: "decision-id", status: decisionStatus, decision_type: currentKind, payload: {}, attempts: [] }]));
    }
    if (parsed.pathname.endsWith("/empire_decisions") && options.method === "PATCH") return new Response(JSON.stringify([{ id: "decision-id" }]));
    throw new Error("unexpected external request in fake-only decision test");
  };
  Object.assign(process.env, { SUPABASE_URL: "https://supabase.contract.test", SUPABASE_SERVICE_ROLE_KEY: SERVICE, EMPIRE_TENANT_ID: "fixture-tenant", EMPIRE_SHARED_KEY: SHARED, EMPIRE_EDIT_KEY: EDIT, EMPIRE_LIVE: "0" });
  try {
    for (const [kind, action] of routes) {
      currentKind = kind;
      const route = await import(`../app/empire/${kind}/${action}/route.js`);
      const success = await parse(await route.POST(request(`/empire/${kind}/${action}`)));
      assert.equal(success.status, 200);
      for (const field of ["ok", "id", "decision", "route", "status", "applied"]) assert.ok(Object.hasOwn(success.body, field));
      assert.equal(success.body.route, kind);
      assert.equal(success.body.decision, action);
      assert.equal(success.body.applied, false);

      delete process.env.EMPIRE_SHARED_KEY;
      const disabled = await parse(await route.POST(request(`/empire/${kind}/${action}`, { shared: "" })));
      assert.equal(disabled.status, 503);
      assert.equal(disabled.body.applied, false);
      process.env.EMPIRE_SHARED_KEY = SHARED;
      const wrong = await parse(await route.POST(request(`/empire/${kind}/${action}`, { shared: "bad-key" })));
      assert.equal(wrong.status, 401);
      assert.equal(wrong.body.applied, false);

      decisionStatus = "missing";
      // This fake is a generic lookup test for the exact route shape; repository query filters are tenant-scoped.
      const unknown = await parse(await route.POST(request(`/empire/${kind}/${action}`)));
      assert.equal(unknown.status, 404);
      for (const field of ["ok", "error", "applied", "route", "id", "decision", "status"]) assert.ok(Object.hasOwn(unknown.body, field));

      decisionStatus = "approved";
      const duplicate = await parse(await route.POST(request(`/empire/${kind}/${action}`)));
      assert.equal(duplicate.status, 409);
      assert.equal(duplicate.body.status, "approved");
      assert.equal(duplicate.body.applied, false);
      decisionStatus = "pending";
    }
  } finally {
    global.fetch = originalFetch;
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, oldEnv);
  }
});

test("startup route self-check emits no line when all 63 fake-backed route/request fields are present", async () => {
  const answers = await captureEmpireRouteAnswers();
  for (const [filename, value] of Object.entries(answers)) fs.writeFileSync(path.join(EXAMPLES, filename), `${JSON.stringify(value, null, 2)}\n`);
  const lines = [];
  assert.deepEqual(checkEmpireContractExamples({ directory: EXAMPLES, log: (line) => lines.push(line) }), []);
  assert.deepEqual(lines, []);
});
