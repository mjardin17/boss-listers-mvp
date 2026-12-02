const test = require("node:test");
const assert = require("node:assert/strict");
const { loadTsModule } = require("./helpers/load-ts");

const { checkSendAllowed, checkApproveAllowed, findUnknownNumbers, sameWords, SEND_CONFIRMATION, APPROVE_CONFIRMATION } =
  loadTsModule("lib/assistant/approval.ts");

function draft(over) {
  return {
    id: "d1",
    messageId: "ebay:c1",
    source: "ebay",
    conversationId: "c1",
    to: "buyer",
    subject: "Re: order",
    body: "It ships tomorrow.",
    provider: "gemini",
    model: "gemini-2.5-flash",
    status: "draft",
    editedByUser: false,
    createdAt: "2026-11-25T10:00:00.000Z",
    updatedAt: "2026-11-25T10:00:00.000Z",
    approvedBody: null,
    approvedAt: null,
    sentAt: null,
    sendError: null,
    ...over,
  };
}

const APPROVED = draft({ status: "approved", approvedBody: "It ships tomorrow.", approvedAt: "2026-11-25T10:00:00.000Z" });

test("a draft that was not approved cannot be sent", () => {
  const result = checkSendAllowed(draft(), "It ships tomorrow.", SEND_CONFIRMATION);
  assert.equal(result.ok, false);
  assert.match(result.reason, /Approve the reply first/);
});

test("sending without the OK button is refused", () => {
  const result = checkSendAllowed(APPROVED, "It ships tomorrow.", "");
  assert.equal(result.ok, false);
  assert.match(result.reason, /OK button/);
});

test("an approved draft with the same words can be sent", () => {
  assert.equal(checkSendAllowed(APPROVED, "It ships tomorrow.", SEND_CONFIRMATION).ok, true);
});

test("words changed after approval are caught", () => {
  const result = checkSendAllowed(APPROVED, "It ships today, free shipping!", SEND_CONFIRMATION);
  assert.equal(result.ok, false);
  assert.match(result.reason, /words changed/);
});

test("a reply that was already sent cannot be sent again", () => {
  const sent = draft({ status: "sent", approvedBody: "It ships tomorrow." });
  const result = checkSendAllowed(sent, "It ships tomorrow.", SEND_CONFIRMATION);
  assert.equal(result.ok, false);
  assert.match(result.reason, /already sent/);
});

test("a missing draft is refused", () => {
  assert.equal(checkSendAllowed(null, "hello", SEND_CONFIRMATION).ok, false);
});

test("an empty reply cannot be approved", () => {
  assert.equal(checkApproveAllowed(draft(), "   ").ok, false);
  assert.equal(checkApproveAllowed(draft(), "It ships tomorrow.").ok, true);
});

test("a sent reply cannot be approved again", () => {
  const sent = draft({ status: "sent" });
  assert.equal(checkApproveAllowed(sent, "hello").ok, false);
});

test("the two confirmation words are not the same", () => {
  assert.notEqual(SEND_CONFIRMATION, APPROVE_CONFIRMATION);
  assert.equal(sameWords("hello  ", " hello\n"), true);
});

test("numbers that are not in the facts are pointed out", () => {
  const facts = "Order id: 12345\nTotal paid: 42 USD";
  assert.deepStrictEqual(findUnknownNumbers("I can do $7 off for you.", facts), ["7"]);
  assert.deepStrictEqual(findUnknownNumbers("Your order 12345 is ready to go.", facts), []);
});
