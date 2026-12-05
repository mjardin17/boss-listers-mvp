const test = require("node:test");
const assert = require("node:assert/strict");
const { loadTsModule } = require("./helpers/load-ts");

const { extractPromises, promiseReminders, readDueDate, nextWeekday, reminderLabel } = loadTsModule(
  "lib/assistant/promiseTracker.ts",
);

// A Wednesday, so weekday maths is easy to check by eye.
const NOW = new Date(2026, 10, 25, 10, 0, 0, 0); // Wednesday, local time

function promise(over) {
  return {
    id: "p1",
    source: "ebay",
    buyer: "buyer",
    kind: "ship_date",
    description: "ship it",
    dueDate: null,
    amount: null,
    status: "open",
    sourceMessageId: null,
    draftId: null,
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
    ...over,
  };
}

test("a promise to ship by a weekday gets that day", () => {
  const found = extractPromises("Hi! I will ship it by Friday. Thanks!", NOW);
  assert.equal(found.length, 1);
  assert.equal(found[0].kind, "ship_date");
  assert.equal(found[0].dueDate, new Date(2026, 10, 27, 12, 0, 0, 0).toISOString());
});

test("tomorrow means tomorrow", () => {
  const found = extractPromises("No problem, I will ship tomorrow.", NOW);
  assert.equal(found[0].dueDate, new Date(2026, 10, 26, 12, 0, 0, 0).toISOString());
});

test("in three days means three days from now", () => {
  const found = extractPromises("I will ship in 3 days.", NOW);
  assert.equal(found[0].dueDate, new Date(2026, 10, 28, 12, 0, 0, 0).toISOString());
});

test("a discount is caught and the money is read", () => {
  const found = extractPromises("I can do $5 off for you today.", NOW);
  assert.equal(found[0].kind, "discount");
  assert.equal(found[0].amount, 5);
});

test("a percentage discount is caught too", () => {
  const found = extractPromises("I can offer 10% off if you order now.", NOW);
  assert.equal(found[0].kind, "discount");
  assert.equal(found[0].amount, 10);
});

test("a refund is noticed and is not called a discount", () => {
  const found = extractPromises("I will refund the $12 shipping for you.", NOW);
  assert.equal(found[0].kind, "other");
  assert.equal(found[0].amount, 12);
});

test("a message with no promise in it gives nothing back", () => {
  assert.deepStrictEqual(extractPromises("Is this still available?", NOW), []);
  assert.deepStrictEqual(extractPromises("", NOW), []);
});

test("the same kind of promise is only listed once", () => {
  const found = extractPromises("I will ship it Friday. I will ship it on Friday too.", NOW);
  assert.equal(found.length, 1);
});

test("a weekday that has passed means the next one", () => {
  const monday = nextWeekday("monday", NOW);
  assert.equal(monday.getDate(), 30);
  const wednesday = nextWeekday("wednesday", NOW);
  assert.equal(wednesday.getDate(), 25);
});

test("a date written as numbers is read", () => {
  const date = readDueDate("I will ship on 12/3.", new Date("2026-11-25T10:00:00.000Z"));
  assert.equal(date.getFullYear(), 2026);
  assert.equal(date.getMonth(), 11);
  assert.equal(date.getDate(), 3);
});

test("promises are sorted so the late ones come first", () => {
  const reminders = promiseReminders(
    [
      promise({ id: "late", dueDate: "2026-11-20T12:00:00.000Z" }),
      promise({ id: "later", dueDate: "2026-12-20T12:00:00.000Z" }),
      promise({ id: "today", dueDate: "2026-11-25T12:00:00.000Z" }),
      promise({ id: "done", status: "done", dueDate: "2026-11-10T12:00:00.000Z" }),
    ],
    NOW,
  );
  assert.deepStrictEqual(
    reminders.map((row) => row.state),
    ["overdue", "due_today", "open"],
  );
  assert.equal(reminders[0].daysLeft, -5);
});

test("a promise with no day is still on the list", () => {
  const reminders = promiseReminders([promise({ id: "nodate" })], NOW);
  assert.equal(reminders.length, 1);
  assert.equal(reminders[0].state, "open");
  assert.equal(reminders[0].daysLeft, null);
});

test("the reminder reads in plain words", () => {
  const overdue = promiseReminders([promise({ dueDate: "2026-11-24T12:00:00.000Z" })], NOW)[0];
  assert.equal(reminderLabel(overdue), "1 day late");
});
