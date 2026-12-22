// Buddy goes where Josh says, and never moves him otherwise.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { PAGE_LIST, HOME_PATH, resolvePage, parseNavigation } = require("../lib/buddy/navigation");
const { routeIntent } = require("../lib/buddy/intentRouter");
const { loadTsModule } = require("./helpers/load-ts");
const brain = loadTsModule("lib/buddy/brain.ts");

const ROOT = path.join(__dirname, "..");
const deps = { listProducts: async () => [], listOrders: async () => [] };
const ctx = { page: "/stock", previousPage: "/orders", lessons: [], allowPaid: false };
// Answers each model call with the next scripted reply; fails if none is left.
function scripted(...replies) {
  const calls = { count: 0 };
  const fetchImpl = async (url) => {
    if (url.endsWith("/api/tags")) return { ok: true, status: 200, json: async () => ({ models: [] }) };
    calls.count += 1;
    if (!replies.length) throw new Error("model is off");
    return { ok: true, status: 200, text: async () => "", json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(replies.shift()) }] } }] }) };
  };
  return { options: { env: { GEMINI_API_KEY: "test" }, fetchImpl }, calls };
}
const turn = (text, model, over = {}) => brain.buddyTurn([{ role: "user", text }], { ...ctx, ...over }, deps, (model || scripted()).options);

const ORDINARY = [
  "hi", "what sold today", "list my stock", "sell the Transformers box",
  "how many drafts do I have", "did the shops update overnight", "the video of the Optimus box looks great",
  "do I have a photo of the jacket I want to sell", "I took a picture for the listing yesterday",
  "what is the inventory count after the last sync", "is the commercial done", "do I have different sizes of the jacket",
  "make a note that the video is dark", "make sure the listing photo is right", "do the shops take returns",
  "did you make a video", "what's wrong with my jacket listing", "help me understand the variation fees",
  "show me what sold in my shop", "I am at home", "the stock page is slow", "what is on the main page?",
  "open the box and check inside", "go ahead and price it", "orders", "back in stock?",
];

test("the main page is the page the installed app opens first", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "public/manifest.json"), "utf8"));
  assert.equal(HOME_PATH, manifest.start_url);
});

test("every page Buddy knows really exists", () => {
  for (const { path: page } of PAGE_LIST) {
    const found = [`pages${page}.js`, `pages${page}.tsx`, `pages${page}.ts`, `pages${page}/index.js`, `pages${page}/index.tsx`, `app${page}/page.tsx`, `app${page}/page.js`].some((file) => fs.existsSync(path.join(ROOT, file)));
    assert.ok(found, `${page} has no page file`);
  }
});

test("clear commands resolve, with forgiving words", () => {
  const cases = {
    "go to the main page": "/command", "take me home": "/command", "home": "/command", "Main Page": "/command",
    "go to the start screen": "/command", "go to dashboard": "/command", "open the front page": "/command", "take me to the home screen": "/command",
    "open stock": "/stock", "can you open the stock page please": "/stock", "go back to stock": "/stock",
    "open the order page": "/orders", "bring me to my inboxes": "/inbox", "Hey buddy, take me to drafts": "/channels/create-listing",
    "pull up my storefronts": "/storefronts", "open settings": "/ai-settings",
  };
  for (const [text, want] of Object.entries(cases)) {
    const nav = parseNavigation(text);
    assert.equal(nav?.kind, "go", text);
    assert.equal(nav.page.path, want, text);
  }
  assert.equal(parseNavigation("go back").kind, "back");
  assert.equal(parseNavigation("take me back").kind, "back");
  assert.equal(resolvePage("https://evil.example"), null);
  assert.equal(resolvePage("//evil.example"), null);
});

test("ordinary sentences are not commands: no page, no workflow", () => {
  for (const text of ORDINARY) {
    assert.equal(parseNavigation(text), null, text);
    assert.equal(routeIntent(text), null, text);
  }
});

test("clear workflow commands still start their workflow", () => {
  const cases = { "can you make me a short video": "video", "turn this photo into a listing": "photo_listing", "refresh my ebay stock counts": "stock_sync", "show my drafts": "drafts", "make a product commercial": "commercial" };
  for (const [text, id] of Object.entries(cases)) assert.equal(routeIntent(text)?.id, id, text);
});

test("a clear command navigates at once without asking a model, and says where", async () => {
  const model = scripted();
  const home = await turn("go to the main page", model);
  assert.equal(home.navigate, "/command");
  assert.match(home.reply, /main screen/);
  const back = await turn("go back", model);
  assert.equal(back.navigate, "/orders");
  assert.match(back.reply, /Orders/);
  assert.equal(model.calls.count, 0);
  const already = await turn("open stock", model);
  assert.equal(already.navigate, undefined);
  assert.match(already.reply, /already on Stock/);
  const lost = await turn("go back", model, { previousPage: "//evil.example" });
  assert.equal(lost.navigate, undefined);
  assert.ok(lost.links.length);
});

test("a page that does not exist offers buttons and leaves him where he is", async () => {
  const out = await turn("go to the unicorn page");
  assert.equal(out.navigate, undefined);
  assert.match(out.reply, /unicorn page/);
  assert.ok(out.links.length >= 4);
  assert.ok(out.links.every((item) => PAGE_LIST.some((page) => page.path === item.path)));
});

test("nothing the model does can move him, whatever he typed", async () => {
  for (const text of ORDINARY) {
    const out = await turn(text, scripted({ tool: "open_page", args: { page: "capture" } }, { reply: "You can add it there." }));
    assert.equal(out.navigate, undefined, text);
    assert.deepEqual(out.links, [{ label: "Open Add item", path: "/capture" }], text);
  }
});

test("a workflow shows a button instead of moving him", async () => {
  const out = await turn("make a product commercial");
  assert.equal(out.navigate, undefined);
  assert.equal(out.links[0].path, "/storefronts");
  const live = await turn("make a listing from a photo", undefined, { page: "/buddy-live" });
  assert.equal(live.navigate, undefined);
  assert.equal(live.links[0].path, "/command");
});

test("go somewhere AND do something: both happen, and a dead model is admitted", async () => {
  const both = await turn("open orders and tell me what sold", scripted({ reply: "Nothing sold today." }));
  assert.equal(both.navigate, "/orders");
  assert.match(both.reply, /Nothing sold today/);
  const off = await turn("open orders and tell me what sold");
  assert.equal(off.navigate, "/orders");
  assert.match(off.reply, /could not do the rest/);
});

test("Add item never shows an old draft as if it were today's", () => {
  const capture = fs.readFileSync(path.join(ROOT, "pages/capture.js"), "utf8");
  assert.match(capture, /if \(draftIsFresh\(draft\)\) restoreDraft\(draft\);\s+else setOldDraft\(draft\);/);
  assert.match(capture, /Throw it away and start new/);
});

test("connector words reach the connected accounts and social pages", () => {
  for (const words of ["connector", "connectors", "connector page", "connections"]) {
    assert.equal(resolvePage(words)?.path, "/connected-accounts", words);
  }
  assert.equal(resolvePage("social connections")?.path, "/social");
});
