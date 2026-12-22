"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { handleEmpireBuilders } = require("../lib/empireBuilders");

function fakeDeps(over = {}) {
  const calls = [];
  const chats = [{ id: "default-arena", name: "Arena", url: "https://arena.ai/agent/1", account: "main" }, { id: "default-ai-studio", name: "AI Studio", url: "https://aistudio.google.com/", account: "" }];
  return {
    calls,
    listBuilderChats: () => chats,
    findBuilderChat: ({ id, name }) => chats.find((c) => c.id === id || c.name.toLowerCase() === String(name || "").toLowerCase()) || null,
    ownerTenantId: () => "tenant-1",
    runBuilderPrompt: async (args) => { calls.push(args); return { ok: true, stage: "done", chat: { id: args.chat.id, name: args.chat.name }, prompt: args.prompt, reply: "Done, pushed.", summary: "Arena answered.", message: "Arena answered.\n\nIt pushed.", sent: true, runId: "builder-1", log: ["secret page text"] }; },
    resumeBuilderRun: async (runId) => ({ ok: true, stage: "done", runId, reply: "later answer", message: "ok" }),
    ...over,
  };
}

test("GET lists Buddy's saved builder chats", async () => {
  const out = await handleEmpireBuilders({ method: "GET", deps: fakeDeps() });
  assert.equal(out.status, 200);
  assert.deepEqual(out.body.chats.map((c) => c.name), ["Arena", "AI Studio"]);
});

test("run sends through Buddy's runner as the owner tenant and returns the reply", async () => {
  const deps = fakeDeps();
  const out = await handleEmpireBuilders({ method: "POST", body: { action: "run", chatName: "arena", prompt: "Fix the health pass" }, deps });
  assert.equal(out.status, 200);
  assert.equal(out.body.builderOk, true);
  assert.equal(out.body.reply, "Done, pushed.");
  assert.equal(deps.calls[0].tenantId, "tenant-1");
  assert.equal(deps.calls[0].approved, false);
  assert.equal(deps.calls[0].source, "empire-workspace");
  assert.equal("log" in out.body, false);
});

test("approved passes through only when it is exactly true", async () => {
  const deps = fakeDeps();
  await handleEmpireBuilders({ method: "POST", body: { action: "run", chatId: "default-ai-studio", prompt: "Merge it", approved: "yes" }, deps });
  await handleEmpireBuilders({ method: "POST", body: { action: "run", chatId: "default-ai-studio", prompt: "Merge it", approved: true }, deps });
  assert.deepEqual(deps.calls.map((c) => c.approved), [false, true]);
});

test("unknown chat, empty or long prompt and unknown action are refused before anything runs", async () => {
  const deps = fakeDeps();
  assert.equal((await handleEmpireBuilders({ method: "POST", body: { action: "run", chatName: "nope", prompt: "hi" }, deps })).status, 404);
  assert.equal((await handleEmpireBuilders({ method: "POST", body: { action: "run", chatName: "Arena", prompt: "  " }, deps })).status, 400);
  assert.equal((await handleEmpireBuilders({ method: "POST", body: { action: "run", chatName: "Arena", prompt: "x".repeat(2001) }, deps })).status, 400);
  assert.equal((await handleEmpireBuilders({ method: "POST", body: { action: "click" }, deps })).status, 400);
  assert.equal((await handleEmpireBuilders({ method: "DELETE", deps })).status, 405);
  assert.equal(deps.calls.length, 0);
});

test("resume reads a run that was already sent", async () => {
  const out = await handleEmpireBuilders({ method: "POST", body: { action: "resume", runId: "builder-9" }, deps: fakeDeps() });
  assert.equal(out.body.runId, "builder-9");
  assert.equal(out.body.reply, "later answer");
  const missing = await handleEmpireBuilders({ method: "POST", body: { action: "resume", runId: "x" }, deps: fakeDeps({ resumeBuilderRun: async () => { throw new Error("That builder run is no longer available."); } }) });
  assert.equal(missing.status, 404);
});
