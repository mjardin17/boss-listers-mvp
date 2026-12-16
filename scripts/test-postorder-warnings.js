"use strict";
// Time-critical warnings: no carrier scan at 24/72 hours, and deadline
// countdowns at open/48/24/6 hours for inquiries, returns, cases and buyer
// cancel requests. All data below is made up.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  activeWarnings,
  alertCandidates,
  buyerSays,
  fetchCancellations,
  issuesReport,
  normalizeCancel,
  parseCancellations,
  readWarnings,
  scanStateFromRow,
  timeLeftText,
} = require("../lib/buddy/postOrderWatch");
const { sendWarningAlerts } = require("../lib/checker/alerts");
const { runMorningRun } = require("../lib/morningRun");

const NOW = Date.parse("2026-12-16T12:00:00.000Z");
const HOUR = 3600000;
const ok = (body) => ({ ok: true, status: 200, json: async () => body });

const shippedOrder = (hoursAgo, extra = {}) => ({
  id: "ord-made-up",
  marketplace_order_id: "2-999-00001",
  marketplace: "ebay",
  order_status: "shipped",
  tracking_number: "94000000000000000001",
  carrier: "USPS",
  shipped_at: new Date(NOW - hoursAgo * HOUR).toISOString(),
  order_items: [{ id: "oi-1", title: "Blue Racer", marketplace_item_id: "111111111111" }],
  buyer: "must-never-appear",
  ...extra,
});

const inrIssue = (dueAt) => ({
  kind: "case",
  externalId: "inquiry:7001",
  label: "Item-not-received request",
  status: "OPEN",
  createdAt: "2026-12-10T09:00:00.000Z",
  dueAt,
  deadline: null,
  itemId: "111111111111",
  title: "Blue Racer",
  text: null,
  buyer: "must-never-appear",
});

test("a shipped order with no carrier scan warns at 24 hours and again at 72 hours", () => {
  const scanState = () => "no_scan";
  const at25 = activeWarnings({ issues: [], orders: [shippedOrder(25)], now: NOW, scanState });
  assert.equal(at25.warnings.length, 1);
  assert.match(at25.warnings[0].key, /^scan:24:/);
  assert.match(at25.warnings[0].text, /Blue Racer/);
  assert.match(at25.warnings[0].text, /no carrier scan/i);
  assert.match(at25.warnings[0].text, /Proof of delivery: no/);
  assert.match(at25.warnings[0].text, /Best thing to do/);
  const at73 = activeWarnings({ issues: [], orders: [shippedOrder(73)], now: NOW, scanState });
  assert.equal(at73.warnings.length, 1);
  assert.match(at73.warnings[0].key, /^scan:72:/);
  // Each crossed stage gets its own key, so each can alert exactly once.
  const crossed = alertCandidates({ issues: [], orders: [shippedOrder(73)], now: NOW, scanState }).map((w) => w.key);
  assert.deepEqual([...crossed].sort(), ["scan:24:ord-made-up", "scan:72:ord-made-up"].sort());
  const early = alertCandidates({ issues: [], orders: [shippedOrder(30)], now: NOW, scanState }).map((w) => w.key);
  assert.deepEqual(early, ["scan:24:ord-made-up"]);
  // Before 24 hours there is nothing to warn about yet.
  assert.deepEqual(activeWarnings({ issues: [], orders: [shippedOrder(10)], now: NOW, scanState }).warnings, []);
});

test("a package the carrier already scanned in time gets no warning", () => {
  for (const state of ["scanned", "delivered"]) {
    for (const hours of [25, 73]) {
      assert.deepEqual(activeWarnings({ issues: [], orders: [shippedOrder(hours)], now: NOW, scanState: () => state }).warnings, []);
      assert.deepEqual(alertCandidates({ issues: [], orders: [shippedOrder(hours)], now: NOW, scanState: () => state }), []);
    }
  }
});

test("when the scan state cannot be checked the warning says so and never claims movement", () => {
  assert.equal(scanStateFromRow({ tracking_number: "94000000000000000001", carrier: "USPS" }), "unknown");
  assert.equal(scanStateFromRow({ scan_state: "DELIVERED" }), "delivered");
  assert.equal(scanStateFromRow({ scan_state: "NO_SCAN" }), "no_scan");
  const [warning] = activeWarnings({ issues: [], orders: [shippedOrder(30)], now: NOW }).warnings;
  assert.equal(warning.proofOfDelivery, "cannot check");
  assert.match(warning.text, /Proof of delivery: cannot check/);
  assert.match(warning.text, /do not assume the package has moved/);
  assert.doesNotMatch(warning.text, /\bwas scanned\b|\bin transit\b|\bhas been delivered\b/);
});

test("an open inquiry warns at 48, 24 and 6 hours left — the most urgent stage only", () => {
  const due = new Date(NOW + 50 * HOUR);
  const stages = [
    [49, null],
    [48, "h48"],
    [47, "h48"],
    [24, "h24"],
    [23, "h24"],
    [6, "h6"],
    [5, "h6"],
  ];
  for (const [hoursLeft, stage] of stages) {
    const now = due.getTime() - hoursLeft * HOUR;
    const found = activeWarnings({ issues: [inrIssue(due.toISOString())], orders: [], now });
    if (stage === null) {
      assert.deepEqual(found.warnings, [], `at ${hoursLeft} hours left there is no deadline warning yet`);
      continue;
    }
    assert.equal(found.warnings.length, 1, `at ${hoursLeft} hours left exactly one warning`);
    assert.equal(found.warnings[0].stage, stage);
    assert.match(found.warnings[0].key, new RegExp(`:${stage}$`));
    assert.match(found.warnings[0].text, /hours left/);
  }
  // Overdue is never hidden.
  const overdue = activeWarnings({ issues: [inrIssue(due.toISOString())], orders: [], now: due.getTime() + 2 * HOUR });
  assert.equal(overdue.warnings[0].stage, "h6");
  assert.match(overdue.warnings[0].text, /already passed/);
});

test("every warning stage is emailed exactly once, however often the Checker runs", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "warning-alerts-"));
  const filePath = path.join(dir, "state.json");
  const env = {
    RESEND_API_KEY: "test-key",
    STOCK_ALERT_FROM_EMAIL: "checker@example.test",
    CHECKER_ALERT_EMAIL: "owner@example.test",
  };
  const calls = [];
  const fetchImpl = async (_url, options) => {
    calls.push(JSON.parse(options.body));
    return { ok: true, status: 200 };
  };
  const due = NOW + 49 * HOUR;
  const issue = inrIssue(new Date(due).toISOString());
  const scanState = () => "no_scan";
  const run = (now) =>
    sendWarningAlerts(alertCandidates({ issues: [issue], orders: [shippedOrder(25)], now, scanState }), {
      env,
      filePath,
      fetchImpl,
    });
  try {
    // First pass: the inquiry is open, the package has passed 24 hours with no scan.
    const first = await run(NOW);
    assert.deepEqual([...first.sent].sort(), ["deadline:case:inquiry:7001:open", "scan:24:ord-made-up"].sort());
    const again = await run(NOW);
    assert.deepEqual(again.sent, []);
    assert.equal(again.duplicate.length, 2);
    assert.equal(calls.length, 2);
    assert.match(calls[0].subject, /BossListers:/);
    assert.match(calls[0].text, /One action:/);
    assert.match(calls[0].text, /nothing was refunded, cancelled, messaged or answered/i);
    assert.doesNotMatch(JSON.stringify(calls), /must-never-appear/);
    // 48, 24 and 6 hours left: one new email at each threshold, never twice.
    let out = await run(due - 48 * HOUR);
    assert.equal(out.sent.length, 1);
    assert.match(out.sent[0], /:h48$/);
    assert.equal((await run(due - 48 * HOUR)).sent.length, 0);
    out = await run(due - 24 * HOUR);
    assert.equal(out.sent.length, 1);
    assert.match(out.sent[0], /:h24$/);
    assert.equal((await run(due - 24 * HOUR)).sent.length, 0);
    out = await run(due - 6 * HOUR);
    assert.equal(out.sent.length, 1);
    assert.match(out.sent[0], /:h6$/);
    assert.equal((await run(due - 6 * HOUR)).sent.length, 0);
    assert.equal(calls.length, 5);
    // The 72 hour no-scan stage is a separate, second scan email.
    out = await run(NOW + 48 * HOUR);
    assert.equal(out.sent.length, 1);
    assert.match(out.sent[0], /scan:72:ord-made-up/);
    assert.equal(calls.length, 6);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a closed case stops the warnings", () => {
  const closed = { ...inrIssue(new Date(NOW + 10 * HOUR).toISOString()), status: "INR_CLOSED" };
  assert.deepEqual(activeWarnings({ issues: [closed], now: NOW }).warnings, []);
  assert.deepEqual(alertCandidates({ issues: [closed], now: NOW }), []);
  const appealable = { ...inrIssue(new Date(NOW + 10 * HOUR).toISOString()), status: "APPEALABLE" };
  assert.deepEqual(activeWarnings({ issues: [appealable], now: NOW }).warnings, []);
  // A case that is still open keeps warning.
  assert.equal(activeWarnings({ issues: [inrIssue(new Date(NOW + 10 * HOUR).toISOString())], now: NOW }).warnings.length, 1);
});

test("a missing eBay date says cannot check instead of working one out by hand", () => {
  const issue = { ...inrIssue(null), dueAt: null, deadline: null };
  const [warning] = activeWarnings({ issues: [issue], now: NOW }).warnings;
  assert.equal(warning.stage, "nodate");
  assert.match(warning.text, /did not return the exact time/);
  assert.match(warning.text, /cannot be checked/);
  assert.doesNotMatch(warning.text, /hours left/);
  assert.doesNotMatch(timeLeftText(null, NOW), /\d/);
  const [open] = alertCandidates({ issues: [issue], now: NOW });
  assert.equal(open.stage, "open");
  assert.match(open.text, /cannot be checked/);
});

test("when the eBay read fails the report says so and never reports all clear", async () => {
  const failing = async (url) => {
    const u = String(url);
    if (u.includes("/return/") || u.includes("/inquiry/") || u.includes("casemanagement") || u.includes("cancellation"))
      return { ok: false, status: 503, json: async () => ({}) };
    return ok({});
  };
  const found = await readWarnings({ token: "tok", request: failing, orders: [] });
  assert.ok(found.warnings.some((w) => w.key === "read:ebay"), "the read failure itself is a warning");
  assert.equal(found.warnings[0].key, "read:ebay");
  assert.match(found.warnings[0].text, /could not be read/);
  assert.ok(found.alerts.some((w) => w.key === "read:ebay"));
  assert.ok(found.notes.length >= 4, "each failed source is named");
  assert.ok(found.notes.some((note) => note.startsWith("cases:")));
  const report = issuesReport({ issues: found.issues, notes: found.notes, warnings: found.warnings });
  assert.equal(report.complete, false);
  const text = JSON.stringify(report);
  assert.doesNotMatch(text, /all clear|everything is fine|no open returns/i);
});

test("a deadline warning names the item, the buyer's words, the time left, the proof and one action", () => {
  const due = new Date(NOW + 30 * HOUR).toISOString();
  const issue = { ...inrIssue(due), text: "NOT_RECEIVED" };
  const [warning] = activeWarnings({ issues: [issue], orders: [shippedOrder(120)], now: NOW }).warnings;
  assert.match(warning.text, /Blue Racer/); // which item
  assert.match(warning.text, /never arrived/); // what the buyer says
  assert.match(warning.text, /eBay needs your answer by .*30 hours left/); // how long is left, from eBay's date
  assert.match(warning.text, /Proof of delivery: cannot check/); // whether there is proof
  assert.match(warning.text, /offering a refund is not enough/); // no proof → refund must be sent
  assert.match(warning.text, /refund has to be sent before the deadline/);
  assert.match(warning.text, /Best thing to do/); // the one best thing
  assert.doesNotMatch(JSON.stringify(warning), /must-never-appear/);
  // With delivery proven, the advice changes to showing the proof.
  const [proven] = activeWarnings({
    issues: [issue],
    orders: [shippedOrder(120)],
    now: NOW,
    scanState: () => "delivered",
  }).warnings;
  assert.match(proven.text, /Proof of delivery: yes/);
  assert.doesNotMatch(proven.text, /offering a refund is not enough/);
  // Free-text buyer words are quoted, not invented.
  assert.match(buyerSays({ kind: "case", text: "Never got the package" }), /Never got the package/);
  assert.match(buyerSays({ kind: "case", text: "DEFECTIVE_ITEM" }), /defective/);
});

test("a buyer cancel request counts down from eBay's own sellerResponseDueDate", async () => {
  const member = {
    cancelId: "C-501",
    cancelStatus: "CANCEL_REQUESTED",
    cancelRequestDate: { value: "2026-12-15T08:00:00.000Z" },
    sellerResponseDueDate: { value: "2026-12-17T08:00:00.000Z" },
    cancelReason: "BUYER_NO_LONGER_WANTS",
    itemId: "111111111111",
  };
  const closed = {
    ...member,
    cancelId: "C-502",
    cancelStatus: "APPROVED",
    cancelCloseDate: { value: "2026-12-16T00:00:00.000Z" },
  };
  const normalized = normalizeCancel(member);
  assert.equal(normalized.kind, "cancel");
  assert.equal(normalized.dueAt, "2026-12-17T08:00:00.000Z");
  assert.equal(normalized.deadline, "2026-12-17T08:00:00.000Z");
  assert.match(buyerSays(normalized), /no longer wants the order/);
  assert.equal(parseCancellations({ cancellations: [member, closed] }).length, 2);
  const listed = await fetchCancellations({
    token: "t",
    request: async () => ok({ cancellations: [member, closed] }),
  });
  assert.deepEqual(listed.map((row) => row.externalId), ["C-501"], "closed cancellations are not open");
  const now = Date.parse("2026-12-16T10:00:00.000Z"); // 22 hours left
  const [warning] = activeWarnings({ issues: listed, now }).warnings;
  assert.equal(warning.stage, "h24");
  assert.match(warning.text, /2026-12-17T08:00:00.000Z — 22 hours left/);
  assert.match(warning.label, /Buyer cancel request/);
  assert.match(warning.text, /eBay item 111111111111/);
  assert.match(warning.text, /offering a refund is not enough/);
  assert.match(warning.url, /ebay\.com/);
});

test("the morning list receives the warnings the watch returns", async () => {
  const report = await runMorningRun({
    steps: {
      postorder_watch: async () => ({
        detail: "watch ran",
        warnings: [
          {
            key: "deadline:case:inquiry:7001:h6",
            label: "Item-not-received request — 6 hours left",
            text: "Blue Racer: the buyer says the item never arrived. eBay needs your answer by 2026-12-16T18:00:00.000Z — 6 hours left. Proof of delivery: no. Best thing to do: send the refund before the deadline.",
            url: "https://www.ebay.com/sh/cases",
          },
        ],
      }),
    },
    now: () => new Date("2026-12-16T12:00:00.000Z"),
  });
  assert.equal(report.warnings.length, 1);
  assert.equal(report.warnings[0].step, "postorder_watch");
  assert.match(report.warnings[0].text, /6 hours left/);
  assert.deepEqual(report.summary, { done: 1, failed: 0, needsYou: 0 });
});

test("the warnings show at the top of the Checker page, in the morning list, and the schedule is hourly", () => {
  const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
  assert.match(read("pages/checker.js"), /report\.warnings/);
  assert.match(read("pages/checker.js"), /eBay deadlines/);
  assert.match(read("pages/buddy-live.js"), /report\.warnings/);
  assert.match(read("pages/api/checker.ts"), /readWarnings/);
  assert.match(read("pages/api/checker.ts"), /sendWarningAlerts/);
  assert.match(read("pages/api/empire/issues.js"), /warningsReport/);
  assert.match(read("pages/api/buddy/issues.js"), /warnings/);
  assert.match(read("scripts/install-checker-task.ps1"), /RepetitionInterval \(New-TimeSpan -Hours 1\)/);
  assert.match(read("scripts/install-checker-task.ps1"), /no-scan warnings/);
});

test("the watch stays read only: it never refunds, cancels, messages or answers", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "lib/buddy/postOrderWatch.js"), "utf8");
  assert.doesNotMatch(source, /issue_refund|\/escalate|send_message|provide_shipment_info|cancellation\/[^"']*\/approve|cancellation\/[^"']*\/reject/);
  const checker = fs.readFileSync(path.join(__dirname, "..", "pages/api/checker.ts"), "utf8");
  assert.doesNotMatch(checker, /issue_refund|send_message|cancellation\/[^"']*\/approve/);
  // Every warning links only to an eBay page, and the text carries no other link.
  const samples = [
    ...activeWarnings({ issues: [inrIssue(new Date(NOW + 10 * HOUR).toISOString())], orders: [shippedOrder(30)], now: NOW })
      .warnings,
    ...alertCandidates({ issues: [inrIssue(null)], orders: [], now: NOW }),
  ];
  assert.ok(samples.length >= 3);
  for (const warning of samples) {
    assert.match(warning.url, /ebay\.com/, warning.key);
    assert.doesNotMatch(warning.text, /https?:\/\//, warning.key);
  }
});
