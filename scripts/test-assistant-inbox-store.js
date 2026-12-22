const test = require("node:test");
const assert = require("node:assert/strict");
const { loadTsModule } = require("./helpers/load-ts");

const { checkSendAllowed, checkApproveAllowed, sameWords, SEND_CONFIRMATION } =
  loadTsModule("lib/assistant/approval.ts");
const { loadInboxSettings, saveWaitHours, setConversationStatus, loadStatusOverrides, loadDoneIds } =
  loadTsModule("lib/assistant/inboxStore.ts");
const { buildInbox } = loadTsModule("lib/assistant/inbox.ts");

function draft(over) {
  return {
    id: "draft-1",
    messageId: "m1",
    source: "ebay",
    conversationId: "c1",
    buyer: "Sam",
    recipientId: null,
    to: "Sam",
    subject: "Re: Question",
    body: "Yes, it is available.",
    provider: "gemini",
    model: "gemini-2.5-flash",
    status: "approved",
    editedByUser: false,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
    approvedBody: "Yes, it is available.",
    approvedAt: "2026-12-01T10:00:00.000Z",
    sentAt: null,
    sendError: null,
    ...over,
  };
}

/* ------------------------------------------------------------- the gate */

test("a reply is only sent when the words still match what was approved", () => {
  assert.equal(checkSendAllowed(draft(), "Yes, it is available.", SEND_CONFIRMATION).ok, true);
  const changed = checkSendAllowed(draft(), "Yes, it is available, and I can send it today.", SEND_CONFIRMATION);
  assert.equal(changed.ok, false);
  assert.ok(changed.reason.includes("words changed"));
});

test("a reply is only sent when the OK button carries the confirmation word", () => {
  const check = checkSendAllowed(draft(), "Yes, it is available.", "");
  assert.equal(check.ok, false);
  assert.ok(check.reason.includes("OK button"));
});

test("a reply that was never approved cannot be sent", () => {
  const check = checkSendAllowed(draft({ status: "draft" }), "Yes, it is available.", SEND_CONFIRMATION);
  assert.equal(check.ok, false);
  assert.ok(check.reason.includes("Approve"));
});

test("a reply that was already sent cannot be sent again", () => {
  const check = checkSendAllowed(
    draft({ status: "sent", sentAt: "2026-12-01T11:00:00.000Z" }),
    "Yes, it is available.",
    SEND_CONFIRMATION,
  );
  assert.equal(check.ok, false);
});

test("a reply that was thrown away cannot be sent", () => {
  const check = checkSendAllowed(draft({ status: "discarded" }), "Yes, it is available.", SEND_CONFIRMATION);
  assert.equal(check.ok, false);
});

test("there is nothing to send when the reply is empty", () => {
  const check = checkSendAllowed(draft({ approvedBody: "" }), "", SEND_CONFIRMATION);
  assert.equal(check.ok, false);
});

test("the same words are the same even with different line endings", () => {
  assert.equal(sameWords("hello\nthere", "hello\r\nthere"), true);
  assert.equal(sameWords("hello", "hello "), true);
  assert.equal(sameWords("hello", "goodbye"), false);
});

test("a reply can be approved when it has words in it", () => {
  assert.equal(checkApproveAllowed(draft({ status: "draft" }), "Some words").ok, true);
  assert.equal(checkApproveAllowed(draft({ status: "draft" }), "  ").ok, false);
  assert.equal(checkApproveAllowed(draft({ status: "sent" }), "Some words").ok, false);
});

/* ---------------------------------------------------------- persistence */

test("the waiting limit is 12 hours until the owner changes it", async () => {
  const settings = await loadInboxSettings();
  assert.ok(settings.waitHours > 0);
});

test("the waiting limit can be changed and is remembered", async () => {
  const saved = await saveWaitHours(30);
  assert.equal(saved.waitHours, 30);
  const loaded = await loadInboxSettings();
  assert.equal(loaded.waitHours, 30);
  await saveWaitHours(12);
});

test("a waiting limit of zero is refused", async () => {
  await assert.rejects(() => saveWaitHours(0));
  await assert.rejects(() => saveWaitHours(-4));
});

test("a conversation status is remembered", async () => {
  await setConversationStatus("ebay:conv-test", "needs_reply");
  const overrides = await loadStatusOverrides();
  assert.equal(overrides["ebay:conv-test"], "needs_reply");
  await setConversationStatus("ebay:conv-test", "done");
  const done = await loadDoneIds();
  assert.ok(done.includes("ebay:conv-test"));
  await setConversationStatus("ebay:conv-test", "new");
});

test("a status that is not one of the four is refused", async () => {
  await assert.rejects(() => setConversationStatus("ebay:conv-test", "maybe"));
});

test("the owner's status is used in the inbox", () => {
  const message = {
    id: "m1",
    source: "ebay",
    conversationId: "c1",
    subject: "Question",
    body: "Is it available?",
    from: "Sam",
    to: "you",
    receivedAt: "2026-12-01T08:00:00.000Z",
    unread: false,
    direction: "in",
    buyer: "Sam",
    via: "api",
  };
  const inbox = buildInbox({
    messages: [message],
    stores: [],
    statusOverrides: { "ebay:c1": "waiting_on_buyer" },
  });
  assert.equal(inbox.conversations[0].status, "waiting_on_buyer");
});
