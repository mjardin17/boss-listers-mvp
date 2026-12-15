"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createBuddyBrowser } = require("../lib/buddy/browser");
const { listBuilderChats, saveBuilderChat, findBuilderChat, deleteBuilderChat } = require("../lib/buddy/builderChats");
const { parseBuilderCommand } = require("../lib/buddy/builderIntent");
const { classifyRequest, classifyControl, controlAllowed, looksSecret, redactSecrets } = require("../lib/buddy/builderSafety");
const { loadTsModule } = require("./helpers/load-ts");
const runner = loadTsModule("lib/buddy/builderRunner.ts");

function tempFile(name = "chats.json") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "buddy-builders-test-"));
  return { dir, file: path.join(dir, name), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test("the saved builder-chat list can add, edit, find and remove chats without storing credentials", () => {
  const temp = tempFile();
  try {
    assert.equal(listBuilderChats({ file: temp.file }).length, 2);
    const saved = saveBuilderChat({ name: "Arena Josh", url: "https://arena.ai/chat/123", account: "Josh work", file: temp.file, now: () => "2026-01-01T00:00:00.000Z" });
    assert.equal(saved.account, "Josh work");
    assert.equal(findBuilderChat({ name: "arena", file: temp.file }).id, "default-arena");
    const changed = saveBuilderChat({ id: saved.id, name: "Arena coding", url: "https://arena.ai/chat/456", account: "Josh", file: temp.file });
    assert.equal(changed.url, "https://arena.ai/chat/456");
    assert.equal(deleteBuilderChat({ id: saved.id, file: temp.file }), true);
    assert.equal(listBuilderChats({ file: temp.file }).some((chat) => chat.id === saved.id), false);
    assert.equal(deleteBuilderChat({ id: "default-arena", file: path.join(temp.dir, "fresh.json") }), true);
    assert.equal(listBuilderChats({ file: path.join(temp.dir, "fresh.json") }).some((chat) => chat.id === "default-arena"), false);
    assert.throws(() => saveBuilderChat({ name: "Bad", url: "http://localhost", file: temp.file }), /public HTTPS/);
    const text = fs.readFileSync(temp.file, "utf8");
    assert.equal(/password|passcode|token/i.test(text), false);
  } finally { temp.cleanup(); }
});

test("natural commands route to the named builder and reuse the previous user message for 'send this'", () => {
  const send = parseBuilderCommand("send this to Arena", { previousText: "Please build a small inventory search form." });
  assert.equal(send.chat.name, "Arena");
  assert.equal(send.prompt, "Please build a small inventory search form.");
  assert.equal(send.promptSource, "previous");
  const ask = parseBuilderCommand("ask AI Studio to fix the broken mobile layout");
  assert.equal(ask.chat.name, "AI Studio");
  assert.equal(ask.prompt, "fix the broken mobile layout");
  assert.equal(parseBuilderCommand("could you ask AI Studio to update the title")?.prompt, "update the title");
  assert.equal(parseBuilderCommand("I watched an Arena demo", { previousText: "irrelevant" }), null);
  const openBoth = parseBuilderCommand("get me to the sign in part for arena and google studios");
  assert.equal(openBoth.action, "open");
  assert.deepEqual(openBoth.chats.map((c) => c.name), ["Arena", "AI Studio"]);
  assert.equal(parseBuilderCommand("pull up AI Studio")?.action, "open");
});

test("money, upgrades, merges and deletes wait for Josh; Buddy never clicks a spend control", () => {
  for (const prompt of ["Upgrade my Arena plan", "Spend $20 for credits", "Merge this branch into main", "Delete the old project"]) {
    assert.notEqual(classifyRequest(prompt).tier, "none", prompt);
  }
  assert.equal(controlAllowed("Upgrade now", { approved: true }).allowed, false);
  assert.equal(controlAllowed("Merge this branch", { approved: false }).allowed, false);
  assert.equal(controlAllowed("Merge this branch", { approved: true }).allowed, true);
  assert.equal(classifyControl("Submit order").tier, "spend");
  assert.equal(looksSecret("my one-time code is 482901"), true);
  assert.equal(looksSecret("Please fix the item search"), false);
  assert.equal(redactSecrets("Verification code: 482901 and token=abc123"), "Verification code: [hidden] and token: [hidden]");
});

function fakePage(url = "about:blank", title = "Page") {
  return {
    currentUrl: url,
    pageTitle: title,
    closed: false,
    url() { return this.currentUrl; },
    isClosed() { return this.closed; },
    goto: async function (next) { this.currentUrl = next; },
    close: async function () { this.closed = true; },
    title: async function () { return this.pageTitle; },
    locator: () => ({ innerText: async () => "" }),
    screenshot: async () => Buffer.from("image"),
    viewportSize: () => ({ width: 1280, height: 800 }),
    waitForTimeout: async () => {},
    mouse: { click: async () => {} },
    keyboard: { insertText: async () => {} },
  };
}

test("builder tabs stay dedicated while unrelated Buddy pages use a different tab", async () => {
  const pages = [fakePage("about:blank", "Buddy")];
  let contextClosed = false;
  const context = {
    pages: () => pages.filter((page) => !page.closed),
    newPage: async () => { const page = fakePage(); pages.push(page); return page; },
    close: async () => { contextClosed = true; pages.forEach((page) => { page.closed = true; }); },
  };
  const browser = createBuddyBrowser({ launchPersistentContext: async () => context, profileDir: "/tmp/buddy-builder-tabs-test" });
  const arena = await browser.openBuilderTab({ id: "arena", url: "https://arena.ai/chat/123", label: "Arena" });
  const studio = await browser.openBuilderTab({ id: "studio", url: "https://aistudio.google.com/", label: "AI Studio" });
  assert.equal(arena.reused, false);
  assert.equal(studio.reused, false);
  const arenaPage = browser.builderPage("arena");
  const reused = await browser.openBuilderTab({ id: "arena", url: "https://arena.ai/chat/123", label: "Arena" });
  assert.equal(reused.reused, true);
  await browser.beginTask({ task: "Open an unrelated public page", url: "https://example.com" });
  assert.equal(browser.builderPage("arena"), arenaPage);
  assert.equal(arenaPage.url(), "https://arena.ai/chat/123");
  assert.equal(browser.builderPage("studio").url(), "https://aistudio.google.com/");
  await browser.stop();
  assert.equal(contextClosed, false, "stopping a regular task keeps the saved builder tabs/profile open");
  assert.equal(browser.listBuilderTabs().length, 2);
  await browser.closeBuilderTab("arena");
  assert.equal(arenaPage.closed, true);
  assert.equal(browser.listBuilderTabs().length, 1);
});

test("builder messages use the named composer, send once, wait for the reply and use only free providers", async () => {
  const controls = [
    { index: 0, tag: "textarea", role: "textarea", label: "Message", placeholder: "Ask anything", inputType: "", name: "prompt", autocomplete: "", disabled: false, contenteditable: false },
    { index: 1, tag: "button", role: "button", label: "Send", placeholder: "", inputType: "", name: "", autocomplete: "", disabled: false, contenteditable: false },
  ];
  let body = "Previous conversation";
  const typed = [];
  const clicked = [];
  const page = {
    keyboard: { insertText: async (value) => typed.push(value) },
    locator: () => ({ nth: (index) => ({
      fill: async (value) => typed.push(value),
      click: async () => { clicked.push(index); if (index === 1) body += "\n\nPlease update the search panel.\n\nDone — I made the search responsive on mobile and added a clear button."; },
      press: async () => {},
    }) }),
  };
  const mockBrowser = {
    openBuilderTab: async () => ({ reused: false }),
    readBuilderTab: async () => ({ body, controls, title: "Arena", url: "https://arena.ai/chat/123" }),
    builderPage: () => page,
  };
  const result = await runner.runBuilderPrompt({
    chat: { id: "arena", name: "Arena", url: "https://arena.ai/chat/123", account: "Josh" },
    prompt: "Please update the search panel.",
    browser: mockBrowser,
    ollama: { probe: async () => ({ reachable: true, models: ["qwen2.5:7b"] }) },
    generate: async () => ({ provider: "local", model: "qwen2.5:7b", text: "Arena made the search responsive and added a clear button." }),
    sleep: async () => {},
    pollMs: 0,
  });
  assert.equal(result.ok, true);
  assert.equal(result.sent, true);
  assert.match(result.reply, /Done — I made the search responsive/);
  assert.deepEqual(typed, ["Please update the search panel."]);
  assert.deepEqual(clicked, [1]);
  assert.equal(runner.builderProviderOptions({}).freeOnly, true);
  assert.equal(runner.builderProviderOptions({}).allowPaid, false);
  for (const provider of ["deepseek", "openai", "anthropic"]) assert.ok(runner.builderProviderOptions({}).hold(provider));
  for (const provider of ["local", "gemini", "groq", "openrouter", "mistral", "github", "nvidia", "huggingface"]) assert.equal(runner.builderProviderOptions({}).hold(provider), null);
});

test("builder login pages stop for Josh before Buddy types or sends anything", async () => {
  let typed = false;
  const result = await runner.runBuilderPrompt({
    chat: { id: "studio", name: "AI Studio", url: "https://aistudio.google.com/" },
    prompt: "Fix the mobile layout.",
    ollama: { probe: async () => ({ reachable: true, models: [] }) },
    browser: {
      openBuilderTab: async () => ({ reused: false }),
      readBuilderTab: async () => ({ title: "Sign in", body: "Continue with Google", controls: [{ index: 0, tag: "input", label: "Password", inputType: "password", name: "password", autocomplete: "current-password", disabled: false }] }),
      builderPage: () => { typed = true; throw new Error("Buddy must not touch the sign-in page"); },
    },
  });
  assert.equal(result.stage, "needs_josh");
  assert.match(result.message, /sign in there yourself/);
  assert.equal(typed, false);
});

test("spending and destructive prompts are not sent before a Josh approval", async () => {
  let opened = false;
  const result = await runner.runBuilderPrompt({
    chat: { id: "arena", name: "Arena", url: "https://arena.ai/" },
    prompt: "Delete the old app and merge the new branch.",
    browser: { openBuilderTab: async () => { opened = true; } },
  });
  assert.equal(result.stage, "needs_approval");
  assert.equal(opened, false);
});

// ---- Long Arena chats and the review panel that hides the message box ------
const control = (index, tag, label, extra = {}) => ({ index, tag, role: tag, label, placeholder: "", inputType: "", name: "", autocomplete: "", disabled: false, contenteditable: false, ...extra });

function arenaWithReviewPanel({ closes = true } = {}) {
  const state = { panel: true, closed: 0, sent: [], rated: 0 };
  const page = {
    getByRole: (_role, { name }) => ({ first: () => ({ click: async () => {
      assert.ok(name.test("Close review panel"));
      state.closed += 1;
      if (closes) state.panel = false;
    } }) }),
    locator: () => ({ nth: (index) => ({
      fill: async (text) => { assert.equal(index, 1); state.draft = text; },
      press: async () => { state.sent.push(state.draft); state.panel = true; },
      click: async () => { state.rated += 1; },
    }) }),
  };
  const browser = {
    openBuilderTab: async () => ({ reused: true }),
    builderPage: () => page,
    readBuilderTab: async () => ({
      title: "Arena",
      body: `Old answer${state.sent.map((text) => `\n\n${text}\n\nAdded the box.`).join("")}${state.panel ? "\nWas this task successful?\nYes\nNo\nKeep working" : ""}`,
      controls: state.panel
        ? [control(0, "button", "Create pull request"), control(1, "button", "Close review panel"), control(2, "button", "Yes"), control(3, "button", "No")]
        : [control(0, "button", "Create pull request"), control(1, "div", "What would you like to do?", { contenteditable: true })],
    }),
  };
  return { state, browser };
}

const reviewRun = (browser, prompt) => runner.runBuilderPrompt({
  chat: { id: "arena", name: "Arena", url: "https://arena.ai/agent/123" }, prompt, browser,
  ollama: { probe: async () => ({ reachable: true, models: [] }) },
  generate: async () => ({ provider: "local", model: "m", text: "Arena added the box." }),
  sleep: async () => {}, pollMs: 0,
});

test("Buddy closes Arena's review panel without rating, so a second message also sends", async () => {
  const { state, browser } = arenaWithReviewPanel();
  const first = await reviewRun(browser, "Add a search box.");
  const second = await reviewRun(browser, "Add a filter box.");
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.deepEqual(state.sent, ["Add a search box.", "Add a filter box."]);
  assert.equal(second.reply, "Added the box.", "the review question is not part of the answer");
  assert.equal(state.closed, 2);
  assert.equal(state.rated, 0);
});

test("a review panel that will not close fails plainly and sends nothing", async () => {
  const { state, browser } = arenaWithReviewPanel({ closes: false });
  const result = await reviewRun(browser, "Add a search box.");
  assert.equal(result.ok, false);
  assert.equal(result.sent, false);
  assert.match(result.message, /could not find the message box/);
  assert.deepEqual(state.sent, []);
});

test("file names in a coding chat are not mistaken for a sign-in page", () => {
  assert.equal(runner.needsSignIn({ title: "Arena", body: "chat", controls: [control(0, "button", "pages/login.js")] }), false);
  assert.equal(runner.needsSignIn({ title: "Arena", body: "chat", controls: [control(0, "button", "Continue with email")] }), true);
});

test("a builder tab reads the newest text and asks for controls past the first 100", async () => {
  let limit = 0;
  const page = fakePage("about:blank", "Arena");
  page.locator = () => ({ innerText: async () => `START${"x".repeat(40000)}NEWEST ANSWER` });
  page.evaluate = async (_fn, max) => { limit = max; return []; };
  const browser = createBuddyBrowser({ launchPersistentContext: async () => ({ pages: () => [], newPage: async () => page, close: async () => {} }), profileDir: path.join(os.tmpdir(), "buddy-long-chat-test") });
  await browser.openBuilderTab({ id: "arena", url: "https://arena.ai/agent/123", label: "Arena" });
  const view = await browser.readBuilderTab("arena");
  assert.ok(view.body.startsWith("START"));
  assert.ok(view.body.endsWith("NEWEST ANSWER"));
  assert.ok(view.body.length < 17000);
  assert.ok(limit >= 1000);
});
