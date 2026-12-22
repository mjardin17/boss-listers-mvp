// The Buddy conversation is kept, kept private, and cannot run a card twice.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "buddy-chat-"));
process.env.BUDDY_CHAT_DIR = dir;
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const store = require("../lib/buddy/chatStore");
const { scrubChat } = require("../lib/buddy/chatScrub");

const price = { type: "set_price", sku: "TF-1", from: 45, to: 40, summary: "Change TF-1 to $40" };
let n = 0;
const tenant = () => `tenant-${(n += 1)}`;
const ask = (t, text = "lower the box to 40", actions = [price]) => {
  const { id } = store.beginTurn(t, { id: `m-${(n += 1)}`, text });
  return { id, ...store.finishTurn(t, { id, reply: { text: "Check the card." }, actions }) };
};

test("the question is saved before the answer exists, and the answer joins it later", () => {
  const t = tenant();
  const { id } = store.beginTurn(t, { id: "m-a", text: "what sold today" });
  assert.equal(store.loadChat(t).messages[0].state, "working");
  store.finishTurn(t, { id, reply: { text: "One order.", links: [{ label: "Open Orders", path: "/orders" }, { label: "bad", path: "//evil.example" }] } });
  const chat = store.loadChat(t);
  assert.deepEqual(chat.messages.map((m) => [m.role, m.text, m.state]), [["user", "what sold today", undefined], ["buddy", "One order.", undefined]]);
  assert.deepEqual(chat.messages[1].links, [{ label: "Open Orders", path: "/orders" }]);
});

test("open cards are saved with the chat; tenants never see each other", () => {
  const t = tenant();
  ask(t);
  const chat = store.loadChat(t);
  assert.equal(chat.cards[0].state, "ask");
  assert.deepEqual(chat.cards[0].action, price);
  assert.equal(store.loadChat(tenant()).messages.length, 0);
  assert.throws(() => store.loadChat("../../etc/passwd"));
});

test("only the last 200 messages are kept, and open cards outlive finished ones", () => {
  const t = tenant();
  for (let i = 0; i < 130; i += 1) ask(t, `question ${i}`, i < 30 ? [price] : []);
  const chat = store.loadChat(t);
  assert.equal(chat.messages.length, 200);
  assert.equal(chat.messages.at(-2).text, "question 129");
  assert.equal(chat.cards.length, 30);
});

test("a card runs once, whoever taps it", () => {
  const t = tenant();
  const [card] = ask(t).cards;
  assert.equal(store.claimCard(t, card.id).ok, true);
  assert.match(store.claimCard(t, card.id).error, /already running/);
  store.finishCard(t, card.id, { ok: true, result: "TF-1 is now $40." });
  assert.match(store.claimCard(t, card.id).error, /already confirmed/);
  // A screen that still shows the old open card cannot reopen it.
  store.saveItems(t, { cards: [{ ...card, state: "ask" }] });
  const chat = store.loadChat(t);
  assert.equal(chat.messages.some((m) => m.outcome === "needs_ok"), false);
  assert.equal(chat.cards[0].state, "done");
  assert.equal(chat.messages.at(-1).outcome, "done");
  assert.equal(chat.messages.at(-1).text, "TF-1 is now $40.\nWhat you confirmed: Change TF-1 to $40");
});

test("a photo card the phone already marked as running can still be taken once", () => {
  const t = tenant();
  store.saveItems(t, { cards: [{ id: "p-1", type: "photo", state: "working", title: "Box" }] });
  assert.equal(store.claimCard(t, "p-1").ok, true);
  store.saveItems(t, { cards: [{ id: "p-1", type: "photo", state: "working", title: "Box" }] });
  assert.equal(store.claimCard(t, "p-1").ok, false);
});

test("nothing says Working for ever after a restart", () => {
  const t = tenant();
  const [card] = ask(t).cards;
  store.claimCard(t, card.id, Date.now());
  store.beginTurn(t, { id: "m-late", text: "what sold today" });
  const chat = store.loadChat(t, Date.now() + store.STALE_MS + 1000);
  assert.equal(chat.messages.some((m) => m.state === "working"), false);
  assert.equal(chat.messages.at(-1).retry, "what sold today");
  assert.equal(chat.cards[0].state, "failed");
});

test("clearing sticks: an old screen or a late answer cannot bring the chat back", () => {
  const t = tenant();
  const first = ask(t);
  const { id } = store.beginTurn(t, { id: "m-slow", text: "slow one" });
  const cleared = store.clearChat(t);
  assert.notEqual(cleared.epoch, first.epoch);
  store.finishTurn(t, { id, reply: { text: "late answer" } });
  store.saveItems(t, { epoch: first.epoch, messages: [{ id: "m-old", role: "user", text: "old" }] });
  assert.deepEqual(store.loadChat(t).messages, []);
});

test("keys, passwords, card numbers and buyer contact details are never saved", () => {
  const t = tenant();
  const secret = "ship to alice@example.com 555-123-4567 at 12 Maple Street, password: hunter2, my pin is 4821, key sk-abcdef123456 card 4111 1111 1111 1111";
  ask(t, secret, [{ ...price, sku: "0123456789012", note: "call 555-123-4567" }]);
  store.saveItems(t, { messages: [{ id: "m-b", role: "buddy", text: secret }], cards: [{ id: "p-2", type: "photo", state: "ask", title: "Box", imageBase64: "AAAA", preview: "data:image/png;base64,AAAA" }] });
  const file = fs.readFileSync(path.join(dir, `${t}.json`), "utf8");
  for (const leak of ["alice@", "555-123", "Maple", "hunter2", "4821", "sk-abcdef", "4111", "AAAA"]) assert.equal(file.includes(leak), false, leak);
  // The stock number must stay exact or Confirm would change the wrong item.
  assert.equal(store.loadChat(t).cards[0].action.sku, "0123456789012");
  assert.equal(scrubChat("Sold 3 for $31.50, order 12-00001-00001"), "Sold 3 for $31.50, order 12-00001-00001");
});

test("a damaged file is set aside, not written over", () => {
  const t = tenant();
  fs.writeFileSync(path.join(dir, `${t}.json`), "{broken");
  assert.deepEqual(store.loadChat(t).messages, []);
  assert.ok(fs.readdirSync(dir).some((name) => name.startsWith(`${t}.json.damaged-`)));
});
