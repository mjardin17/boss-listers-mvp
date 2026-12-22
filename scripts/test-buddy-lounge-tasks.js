// Work for other AIs goes to the Lounge, waits if it is off, and comes back.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "buddy-tasks-"));
process.env.BUDDY_CHAT_DIR = dir;
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const store = require("../lib/buddy/chatStore");
const { loungeRequest } = require("../lib/buddy/loungeIntent");
const { sendToLounge, checkTasks, reportTurn } = require("../lib/buddy/loungeTasks");
const { loadTsModule } = require("./helpers/load-ts");
const brain = loadTsModule("lib/buddy/brain.ts");

let n = 0;
const tenant = () => `task-tenant-${(n += 1)}`;
function lounge() {
  const box = { on: true, status: 201, posts: [], activity: [], token: null };
  const fetchImpl = async (url, options = {}) => {
    if (!box.on) throw new Error("ECONNREFUSED");
    box.token = options.headers?.["X-Activity-Token"];
    if (options.method === "POST") {
      if (box.status !== 201) return { ok: false, status: box.status, json: async () => ({}) };
      box.posts.push(JSON.parse(options.body));
      return { ok: true, status: 201, json: async () => ({ id: box.posts.length }) };
    }
    return { ok: true, status: 200, json: async () => ({ activity: [...box.activity, ...box.posts], notes: [] }) };
  };
  return { box, options: { env: { ACTIVITY_TOKEN: "tok", APP_URL: "https://boss.example.test" }, fetchImpl } };
}
const last = (t) => store.loadChat(t).messages.at(-1);
const job = { who: "any builder", kind: "build", words: "add a dark mode button" };

test("requests for a builder or another AI are recognised; shop work is not", () => {
  const yes = {
    "ask a builder to add a dark mode button": "any builder", "build me a page that tracks gas mileage": "any builder", "fix the bug on the orders page": "any builder",
    "ask Claude to look at the login page": "Claude", "research what vintage lego sells best": "any AI", "check my website for broken links": "any AI",
    "write a job for the camera bug": "any builder", "can you have an AI compare shipping boxes": "any AI",
  };
  for (const [text, who] of Object.entries(yes)) assert.deepEqual([loungeRequest(text)?.who, loungeRequest(text)?.words], [who, text], text);
  for (const text of ["hi", "what sold today", "list my stock", "sell the Transformers box", "build a bundle from slow stock", "make a listing from a photo", "what's in the Buddy Lounge?", "approve the jacket in the lounge", "fix my broken listings", "change the price to 40", "review my orders", "did the site sell anything", "put it in stock", "make a short video"])
    assert.equal(loungeRequest(text), null, text);
  assert.equal(loungeRequest("Send this to the Lounge: fix the header").words, "fix the header");
  assert.equal(loungeRequest("send this to the lounge", { previousText: "fix the header" }).words, "fix the header");
});

test("a job is posted open, in his words, with who it is for, a link back and the token", async () => {
  const t = tenant();
  const { box, options } = lounge();
  const out = await sendToLounge(t, job, options);
  assert.equal(out.outcome, "lounge");
  const [post] = box.posts;
  assert.equal(post.kind, "lounge_task");
  assert.match(post.title, new RegExp(`\\[${out.taskId}\\] OPEN for any builder`));
  for (const part of ["Status: open", "For: any builder", "His words: add a dark mode button", "Joshua's OK"]) assert.ok(post.text.includes(part), part);
  assert.equal(post.link, `https://boss.example.test/buddy-live?task=${out.taskId}`);
  assert.equal(box.token, "tok");
  assert.equal(store.loadChat(t).tasks[0].status, "open");
});

test("keys and buyer contact details never reach the Lounge", async () => {
  const { box, options } = lounge();
  await sendToLounge(tenant(), { ...job, words: "tell alice@example.com 555-123-4567 the key is sk-abcdef123456 password: hunter2" }, options);
  await reportTurn({ question: "email alice@example.com", reply: "Call 555-123-4567", outcome: "answered" }, options);
  assert.equal(box.posts.length, 2);
  assert.doesNotMatch(JSON.stringify(box.posts), /alice@|555-123|sk-abcdef|hunter2/);
});

test("worked and failed results are told in chat, once", async () => {
  const t = tenant();
  const { box, options } = lounge();
  const good = await sendToLounge(t, job, options);
  const bad = await sendToLounge(t, { ...job, words: "check the site" }, options);
  await checkTasks(t, options);
  assert.equal(store.loadChat(t).messages.length, 0, "our own open post is not a result");
  box.activity.push({ source: "claude", kind: "note", outcome: "unknown", title: `${good.taskId} started` });
  await checkTasks(t, options);
  assert.equal(store.loadChat(t).messages.length, 0, "starting is not finishing");
  box.activity.push({ source: "claude", kind: "lounge_task_result", outcome: "worked", title: `[${good.taskId}] done`, text: "Button added on branch dark-mode." });
  box.activity.push({ source: "codex", kind: "lounge_task_result", outcome: "failed", title: bad.taskId, text: "The site did not load." });
  await Promise.all([checkTasks(t, options), checkTasks(t, options)]);
  await checkTasks(t, options);
  const messages = store.loadChat(t).messages;
  assert.equal(messages.length, 2);
  assert.equal(messages[0].outcome, "done");
  assert.match(messages[0].text, /claude finished.*dark mode button[\s\S]*Button added/);
  assert.equal(messages[1].outcome, "failed");
  assert.equal(messages[1].retry, "check the site");
  assert.deepEqual(store.loadChat(t).tasks.map((task) => task.status), ["done", "failed"]);
});

test("Lounge off: he is told, the job is kept, and it is sent once when the Lounge is back", async () => {
  const t = tenant();
  const { box, options } = lounge();
  box.on = false;
  const out = await sendToLounge(t, job, options);
  assert.match(out.reply, /Lounge is off right now.*saved it/);
  // The answer carries the job's real state, so the screen never says "Sent" early.
  const { id } = store.beginTurn(t, { id: "m-off", text: job.words });
  assert.equal(store.finishTurn(t, { id, reply: { ...out, text: out.reply } }).tasks[0].status, "saved");
  store.clearChat(t);
  await checkTasks(t, options);
  assert.equal(store.loadChat(t).tasks[0].status, "saved", "clearing the chat keeps the job");
  box.on = true;
  await Promise.all([checkTasks(t, options), checkTasks(t, options)]);
  assert.equal(box.posts.length, 1);
  assert.match(last(t).text, /Lounge is back, so I sent/);
});

test("a wrong token is named, not reported as off", async () => {
  const { box, options } = lounge();
  box.status = 401;
  assert.match((await sendToLounge(tenant(), job, options)).reply, /running but would not take.*ACTIVITY_TOKEN/);
});

test("the blocked card is never sent", async () => {
  const { box, options } = lounge();
  const out = await sendToLounge(tenant(), { ...job, words: "research Base Set 2 Charizard 4/130" }, options);
  assert.equal(out.outcome, "failed");
  assert.equal(box.posts.length, 0);
});

test("in chat, the AI may hand over odd jobs but not his shop work", async () => {
  const sent = [];
  const deps = { listProducts: async () => [], listOrders: async () => [], sendToLounge: async (task) => { sent.push(task); return { reply: "Sent.", actions: [], outcome: "lounge" }; } };
  const run = (text, replies) => brain.buddyTurn([{ role: "user", text }], { page: "/stock", lessons: [], allowPaid: false }, deps, {
    env: { GEMINI_API_KEY: "test" },
    fetchImpl: async (url) => (url.endsWith("/api/tags") ? { ok: true, status: 200, json: async () => ({ models: [] }) } : { ok: true, status: 200, text: async () => "", json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(replies.shift()) }] } }] }) }),
  });
  assert.equal((await run("ask a builder to add a dark mode button", [])).outcome, "lounge");
  assert.equal((await run("plan my trip to Boston", [{ tool: "send_to_lounge", args: { who: "any AI" } }])).outcome, "lounge");
  assert.equal(sent[1].words, "plan my trip to Boston");
  const shop = await run("sell the Transformers box", [{ tool: "send_to_lounge", args: {} }, { reply: "Which price?" }]);
  assert.equal(shop.reply, "Which price?");
  assert.equal(sent.length, 2);
});
