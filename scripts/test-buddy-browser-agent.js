"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadTsModule } = require("./helpers/load-ts");
const agent = loadTsModule("lib/buddy/browserAgent.ts");
const { assertPublicHttpsUrl, gateReason, RESTRICTED_CONTROL } = require("../lib/buddy/browser");
const { ensureOllama } = require("../lib/buddy/ollama");
const { dueSkills, saveSkill, listSkills, updateSchedule } = require("../lib/buddy/browserSkills");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const OK_TASK = "Find the latest sold price for this card on eBay";
const PLAN = { goal: "find sold price", startUrl: "https://www.ebay.com/sch/i.html?_nkw=card", steps: ["Search sold listings"] };

function fakeBrowser() {
  let state = { active: false, stage: "idle", mode: "buddy", log: [] };
  return {
    snapshot: () => ({ ...state }),
    beginTask: async ({ task, url }) => { state = { ...state, active: true, stage: "running", task, url }; return state; },
    readPage: async () => ({ url: state.url, title: "eBay", body: "Sold listings", controls: [{ index: 0, label: "Search", role: "button" }], screenshot: "mock-image" }),
    addLog: (entry) => state.log.push(entry),
    pauseTask: (message) => { state.stage = "paused"; state.message = message; },
    setResult: (values) => { state = { ...state, ...values }; },
    agentAction: async (action) => { state.action = action; return { stage: state.stage }; },
    complete: async () => {},
  };
}

function aiResponse(value, provider = "local") { return { provider, model: provider === "local" ? "qwen2.5:7b" : "gemini-2.5-flash", text: JSON.stringify(value) }; }

test("Buddy's task planner passes local-first, free-only options to the existing provider router", async () => {
  const browser = fakeBrowser();
  const calls = [];
  let ollamaStarted = false;
  const output = await agent.startBrowserTask(OK_TASK, {
    browser,
    ollama: { probe: async () => ({ reachable: false }), installed: () => true, spawn: () => ({ on() {}, unref() {} }), sleep: async () => { ollamaStarted = true; }, attempts: 1 },
    listLocalModels: async () => ["qwen2.5:7b", "qwen2.5vl:3b"],
    providerOptions: {
      env: { GEMINI_API_KEY: "mock-free-gemini" },
      generateText: async (request, options) => {
        calls.push({ request, options });
        return aiResponse(PLAN, "gemini");
      },
    },
  });
  assert.equal(output.stage, "running");
  await agent.waitForBrowserTask();
  assert.equal(ollamaStarted, true);
  assert.equal(calls[0].options.freeOnly, true);
  assert.equal(calls[0].options.allowPaid, false);
  assert.equal(calls[0].options.hold("gemini"), null);
  assert.ok(calls[0].options.hold("openai"));
  assert.equal(calls[0].options.localModel, "qwen2.5:7b");
  assert.equal(calls[1].request.prompt.includes(OK_TASK), true);
});

test("a browser task can use free cloud fallback when no local model is installed", async () => {
  const browser = fakeBrowser();
  const responses = [
    PLAN,
    { description: "A sold listing result is visible", needsHuman: false, reason: "", facts: ["Sold for $24"] },
    { action: { type: "done", summary: "The sold result is $24." }, reason: "The sold result is visible." },
  ];
  const calls = [];
  await agent.startBrowserTask(OK_TASK, {
    browser,
    ollama: { probe: async () => ({ reachable: false }), installed: () => false },
    listLocalModels: async () => { throw new Error("Ollama is offline"); },
    providerOptions: { generateText: async (request, options) => { calls.push({ request, options }); return aiResponse(responses.shift(), "gemini"); } },
  });
  await agent.waitForBrowserTask();
  assert.equal(calls.length, 3);
  assert.equal(calls[0].options.localModel, "qwen2.5:7b");
  assert.equal(calls[0].options.freeOnly, true);
  assert.equal(calls[0].options.allowPaid, false);
  assert.equal(calls[0].options.hold("gemini"), null);
  assert.equal(calls[0].options.hold("openai"), "not enabled in Buddy's free-only model chain");
  assert.equal(browser.snapshot().stage, "done");
});

test("a browser task retrieves relevant tenant memory before its free-model planner answer", async () => {
  const browser = fakeBrowser();
  const prompts = [];
  let lookedUp = "";
  await agent.startBrowserTask(OK_TASK, {
    browser,
    tenantId: "tenant-memory-test",
    findRelevantMemory: async (query, options) => { lookedUp = `${options.tenantId}:${query}`; return [{ kind: "fact", content: "Josh prefers sold listings only" }]; },
    memoryPrompt: (rows) => rows.map((row) => row.content).join("\\n"),
    ollama: { probe: async () => ({ reachable: true, models: [] }) },
    listLocalModels: async () => ["qwen2.5:7b"],
    providerOptions: { generateText: async (request) => { prompts.push(request.prompt); return aiResponse(PLAN); } },
  });
  await agent.waitForBrowserTask();
  assert.match(lookedUp, /^tenant-memory-test:/);
  assert.match(prompts[0], /Josh prefers sold listings only/);
});

test("each browser step sends its screenshot to vision before the local planner chooses a safe next action", async () => {
  const browser = fakeBrowser();
  const responses = [
    PLAN,
    { description: "A sold listing result is visible", needsHuman: false, reason: "", facts: ["Sold for $24"] },
    { action: { type: "done", summary: "The lowest visible sold price is $24." }, reason: "The sold result is visible." },
  ];
  const calls = [];
  await agent.startBrowserTask(OK_TASK, {
    browser,
    ollama: { probe: async () => ({ reachable: true, models: [] }) },
    listLocalModels: async () => ["qwen2.5:7b", "qwen2.5vl:3b"],
    providerOptions: { generateText: async (request, options) => { calls.push({ request, options }); return aiResponse(responses.shift()); } },
  });
  await agent.waitForBrowserTask();
  assert.equal(calls.length, 3);
  assert.equal(calls[0].options.localModel, "qwen2.5:7b");
  assert.equal(calls[1].options.localModel, "qwen2.5vl:3b");
  assert.equal(calls[1].request.images[0].base64, "mock-image");
  assert.equal(calls[2].options.localModel, "qwen2.5:7b");
  assert.equal(browser.snapshot().stage, "done");
  assert.equal(agent.lastSuccessfulBrowserTask().result, "The lowest visible sold price is $24.");
});

test("task prompts containing credentials or secret tokens are refused before browser startup", async () => {
  for (const prompt of ["Use my password hunter2 to sign in", "Use card 4242 4242 4242 4242", "Open site with api_key=secret123"]) {
    await assert.rejects(() => agent.startBrowserTask(prompt, { browser: fakeBrowser() }), /Do not put passwords/);
  }
});

test("planner rejects non-HTTPS and localhost URLs before browser startup", () => {
  assert.throws(() => assertPublicHttpsUrl("http://example.com"), /public HTTPS/);
  assert.throws(() => assertPublicHttpsUrl("https://127.0.0.1:11434"), /public HTTPS/);
  assert.throws(() => assertPublicHttpsUrl("https://localhost"), /public HTTPS/);
  assert.equal(assertPublicHttpsUrl("https://www.ebay.com"), "https://www.ebay.com/");
  assert.throws(() => agent.parseTaskPlan({ goal: "x", startUrl: "http://example.com" }, "x"), /public HTTPS/);
});

test("password fields and approval language trigger a user turn, but card-search fields do not", () => {
  assert.match(gateReason({ url: "https://seller.example", title: "Account", body: "", controls: [{ inputType: "password", name: "password", label: "" }] }), /password/);
  assert.match(gateReason({ url: "https://seller.example/consent", title: "Agree to continue", body: "", controls: [] }), /sign-in, consent/);
  assert.equal(gateReason({ url: "https://www.ebay.com", title: "Trading cards", body: "", controls: [{ inputType: "text", label: "Search cards" }] }), "");
  assert.equal(RESTRICTED_CONTROL.test("Buy now"), true);
  assert.equal(RESTRICTED_CONTROL.test("Search sold listings"), false);
});

test("Ollama auto-start only launches an installed local service and waits for it to answer", async () => {
  let launches = 0, probes = 0;
  const result = await ensureOllama({
    env: { OLLAMA_BASE_URL: "http://localhost:11434" },
    probe: async () => ({ reachable: ++probes > 1, models: probes > 1 ? ["qwen2.5:7b"] : [] }),
    installed: () => true,
    spawn: () => { launches += 1; return { on() {}, unref() {} }; },
    sleep: async () => {},
    attempts: 3,
  });
  assert.equal(launches, 1);
  assert.equal(result.reachable, true);
  assert.equal(result.started, true);
  const remote = await ensureOllama({ env: { OLLAMA_BASE_URL: "https://ollama.example" }, probe: async () => ({ reachable: false }), installed: () => true, spawn: () => { throw new Error("must not spawn"); } });
  assert.equal(remote.started, false);
});

test("saved browser skills persist only the successful task and schedule due times", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "buddy-skills-test-"));
  const file = path.join(dir, "skills.json");
  const completed = { task: OK_TASK, startUrl: PLAN.startUrl, result: "Sold listings show $24." };
  const skill = saveSkill({ completed, title: "Check this card's sold price", schedule: "daily", file, now: () => "2026-01-01T00:00:00.000Z" });
  assert.equal(listSkills({ file })[0].task, OK_TASK);
  assert.equal(dueSkills({ skills: listSkills({ file }), now: Date.parse("2026-01-01T12:00:00.000Z") }).length, 0);
  assert.equal(dueSkills({ skills: listSkills({ file }), now: Date.parse("2026-01-02T00:00:01.000Z") }).length, 1);
  updateSchedule({ id: skill.id, schedule: "off", file });
  assert.equal(dueSkills({ skills: listSkills({ file }), now: Date.parse("2026-01-10T00:00:00.000Z") }).length, 0);
  assert.throws(() => saveSkill({ completed: null, file }), /completed browser task/);
  fs.rmSync(dir, { recursive: true, force: true });
});
