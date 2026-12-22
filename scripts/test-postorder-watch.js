"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  appealIssue,
  fetchCases,
  fetchInquiries,
  fetchReturns,
  fetchUntracked,
  issuesReport,
  normalizeCase,
  parseCases,
  parseFeedbackXml,
  parseReturns,
  normalizeReturn,
  review,
  sanitize,
  sellerDeadline,
  snapshot,
  whatToDo,
} = require("../lib/buddy/postOrderWatch");

const EMPTY_FEEDBACK_XML = `<?xml version="1.0" encoding="utf-8"?><GetFeedbackResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack></GetFeedbackResponse>`;

const returnMember = {
  returnId: "511",
  state: "RETURN_STARTED",
  creationInfo: { creationDate: "2026-12-11T14:20:11.000Z" },
  responseDueTime: "2026-12-16T14:20:11.000Z",
  item: { itemId: "111111111111", title: "Blue Racer" },
  reason: "NO_LONGER_NEED",
  buyerLoginName: "buyer-one",
};
const caseMember = {
  caseId: 5081,
  caseStatusEnum: "INR_OPEN",
  caseCreationDate: "2026-12-11T09:00:00.000Z",
  responseDueDate: "2026-12-14T09:00:00.000Z",
  itemId: "222222222222",
  itemTitle: "Red Racer",
  buyer: "buyer-two",
};

test("return and case payloads normalize with the deadline kept and buyer dropped", () => {
  const [issue] = parseReturns({ members: [returnMember, { nope: true }] });
  assert.equal(issue.kind, "return");
  assert.equal(issue.externalId, "511");
  assert.equal(issue.status, "RETURN_STARTED");
  assert.equal(issue.deadline, "2026-12-16T14:20:11.000Z");
  assert.equal(issue.itemId, "111111111111");
  assert.equal("buyer" in issue, false);
  assert.equal("buyerLoginName" in issue, false);
  const [flagged] = parseCases({ members: [caseMember] });
  assert.equal(flagged.kind, "case");
  assert.equal(flagged.externalId, "5081");
  assert.equal(flagged.deadline, "2026-12-14T09:00:00.000Z");
  assert.equal("buyer" in flagged, false);
  assert.deepEqual(parseCases({ members: [{ noId: true }] }), []);
});

test("feedback parsing keeps Negative only, from the Trading response", () => {
  const xml = `<?xml version="1.0" encoding="utf-8"?><GetFeedbackResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack><FeedbackArray><Feedback><CommentType>Negative</CommentType><CommentText>Item never arrived</CommentText><TimeOfComment>2026-12-11T18:00:00.000Z</TimeOfComment><ItemID>333333333333</ItemID><ItemTitle>Ornament Book</ItemTitle><TransactionID>77</TransactionID></Feedback><Feedback><CommentType>Positive</CommentType><CommentText>Great seller</CommentText><TimeOfComment>2026-12-10T18:00:00.000Z</TimeOfComment><ItemID>444444444444</ItemID><TransactionID>78</TransactionID></Feedback><Feedback><CommentType>Negative</CommentType><CommentText>Bad</CommentText><TimeOfComment>2026-12-09T08:00:00.000Z</TimeOfComment><ItemID>555555555555</ItemID></Feedback></FeedbackArray></GetFeedbackResponse>`;
  const rows = parseFeedbackXml(xml);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].externalId, "77");
  assert.equal(rows[0].deadline, null);
  assert.equal(rows[1].externalId, "555555555555:2026-12-09T08:00:00.000Z");
  assert.throws(
    () => parseFeedbackXml(`<?xml version="1.0"?><WrongResponse/>`),
    /unexpected Trading API response/,
  );
  assert.throws(
    () =>
      parseFeedbackXml(
        `<?xml version="1.0"?><GetFeedbackResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Failure</Ack><Errors><LongMessage>Token expired</LongMessage></Errors></GetFeedbackResponse>`,
      ),
    /Token expired/,
  );
});

test("what to do states the deadline when eBay gave one and stays honest when not", () => {
  assert.match(whatToDo({ kind: "return", deadline: "2026-12-16" }), /response window ends 2026-12-16/);
  assert.match(whatToDo({ kind: "return", deadline: null }), /did not return a due date/);
  assert.match(whatToDo({ kind: "case", deadline: null }), /Seller Hub/);
  assert.match(whatToDo({ kind: "feedback", deadline: null }), /within 30 days/);
});

test("normalize helpers keep the ids and deadlines the watch needs", () => {
  const c = normalizeCase({
    caseId: "5081",
    caseStatusEnum: "INR_OPEN",
    caseCreationDate: "2026-12-11T09:00:00.000Z",
    responseDueDate: "2026-12-14T09:00:00.000Z",
    itemId: "222222222222",
    itemTitle: "Red Racer",
  });
  assert.equal(c.kind, "case");
  assert.equal(c.externalId, "5081");
  assert.equal(c.deadline, "2026-12-14T09:00:00.000Z");
  assert.equal(c.itemId, "222222222222");
  const r = normalizeReturn({ returnId: "511", state: "ITEM_DELIVERED" });
  assert.equal(r.kind, "return");
  assert.equal(r.deadline, null);
  assert.equal(normalizeCase({ noId: true }), null);
});

test("the watch reads eBay with the seller token and the marketplace header", async () => {
  const calls = [];
  await fetchReturns({
    token: "tok",
    request: async (url, init) => {
      calls.push({ url: String(url), headers: init.headers });
      return { ok: true, status: 200, json: async () => ({ members: [returnMember] }) };
    },
  });
  assert.match(calls[0].url, /post-order\/v2\/return\/search\?.*creation_date_range_from=/);
  assert.equal(calls[0].headers["X-EBAY-API-MARKETPLACE-ID"], "EBAY_US");
  assert.equal(calls[0].headers.Authorization, "IAF tok");
  await fetchCases({
    token: "tok",
    request: async (url) => {
      calls.push({ url: String(url) });
      return { ok: true, status: 200, json: async () => ({ members: [caseMember] }) };
    },
  });
  assert.match(calls[1].url, /post-order\/v2\/casemanagement\/search\?.*case_creation_date_range_from=/);
  const failing = fetchReturns({
    token: "",
    request: async () => ({ ok: true, status: 200, json: async () => ({}) }),
  });
  await assert.rejects(failing, /not connected/);
});

function fakeDb({ known = [] } = {}) {
  const inserted = [];
  return {
    inserted,
    from(table) {
      const builder = {
        data: table === "postorder_issues" ? known : [],
        select() {
          return builder;
        },
        eq() {
          return builder;
        },
        neq() {
          return builder;
        },
        order() {
          return builder;
        },
        range() {
          return { data: builder.data };
        },
        upsert(rows) {
          inserted.push(...rows);
          return { data: rows, error: null };
        },
      };
      return builder;
    },
  };
}

test("a stale eBay access token is force-refreshed once after a 401 before returns/cases are marked unavailable", async () => {
  const calls = [];
  const result = await fetchReturns({
    token: "stale-token",
    refreshToken: async () => "fresh-token",
    request: async (_url, init) => {
      calls.push(init.headers.Authorization);
      if (calls.length === 1) return { ok: false, status: 401, clone: () => ({ json: async () => ({ errors: [{ errorId: 1001, message: "token expired" }] }) }) };
      return { ok: true, status: 200, json: async () => ({ members: [returnMember] }) };
    },
  });
  assert.equal(result.length, 1);
  assert.deepEqual(calls, ["IAF stale-token", "IAF fresh-token"]);
});

test("review flags each new issue once with an approval, and never re-flags", async () => {
  const options = {
    token: "tok",
    request: async (url) => ({
      ok: true,
      status: 200,
      json: async () =>
        String(url).includes("casemanagement")
          ? { members: [caseMember] }
          : String(url).includes("/return/")
            ? { members: [returnMember] }
            : { members: [] },
      text: async () => EMPTY_FEEDBACK_XML,
    }),
  };
  const db = fakeDb();
  const first = await review(db, "owner", "2026-12-12", options);
  assert.deepEqual(
    db.inserted.map((row) => [row.kind, row.external_id]),
    [
      ["return", "511"],
      ["case", "5081"],
    ],
  );
  assert.equal(db.inserted[0].first_seen, "2026-12-12");
  assert.equal("buyerLoginName" in db.inserted[0].payload, false);
  assert.deepEqual(
    first.approvals.map((a) => ({ type: a.type, title: a.title })),
    [
      { type: "postorder", title: "Return request — act today" },
      { type: "postorder", title: "Case — act today" },
    ],
  );
  assert.match(first.approvals[0].summary, /respond by 2026-12-16|response window ends 2026-12-16/);
  assert.match(first.detail, /1 return request, 1 case; 2 new today/);
  assert.doesNotMatch(first.detail, /Unavailable/);
  const db2 = fakeDb({
    known: [
      { kind: "return", external_id: "511" },
      { kind: "case", external_id: "5081" },
    ],
  });
  const second = await review(db2, "owner", "2026-12-12", options);
  assert.deepEqual(second.approvals, []);
  assert.match(second.detail, /0 new today/);
  assert.doesNotMatch(second.detail, /Unavailable/);
});

test("a broken source is reported and never hides the others", async () => {
  const db = fakeDb();
  const out = await review(db, "owner", "2026-12-12", {
    token: "tok",
    request: async (url) =>
      String(url).includes("casemanagement")
        ? { ok: false, status: 403, json: async () => ({}) }
        : {
            ok: true,
            status: 200,
            json: async () => ({ members: [] }),
            text: async () => EMPTY_FEEDBACK_XML,
          },
  });
  assert.match(out.detail, /cases: HTTP 403/);
  assert.deepEqual(out.approvals, []);
});

test("snapshot lists stored issues without any buyer identity", async () => {
  const db = fakeDb({
    known: [
      {
        kind: "feedback",
        external_id: "77",
        first_seen: "2026-12-12",
        payload: {
          kind: "feedback",
          externalId: "77",
          title: "Ornament Book",
          text: "Item never arrived",
          status: "Negative feedback",
          deadline: null,
          buyerLoginName: "sneaky",
        },
      },
      { kind: "case", external_id: "5081", first_seen: "2026-12-12", payload: normalizeCase(caseMember) },
    ],
  });
  const feed = await snapshot(db, "owner");
  assert.deepEqual(
    feed.items.map((i) => i.id),
    ["feedback:77", "case:5081"],
  );
  const text = JSON.stringify(feed);
  assert.doesNotMatch(text, /sneaky|buyer-two|buyer-one/);
  assert.match(feed.items[1].action, /Answer the case/);
  assert.equal(feed.items[1].openUrl, "https://www.ebay.com/sh/cases");
  assert.equal(feed.items[0].label, "Negative feedback");
});

// The shapes below match what eBay returned on 2026-12-15; the ids are made up.
const ok = (body) => ({ ok: true, status: 200, json: async () => body });
const NOW = Date.parse("2026-12-15T20:00:00.000Z");

test("eBay's wrapped dates and nested return fields are read", () => {
  const issue = normalizeReturn({
    returnId: "511",
    state: "RETURN_REQUESTED",
    creationInfo: { item: { itemId: "111111111111" }, reason: "DEFECTIVE_ITEM", creationDate: { value: "2026-10-09T16:37:15.000Z" } },
    sellerResponseDue: { respondByDate: { value: "2026-10-31T06:59:59.000Z" } },
  });
  assert.equal(issue.createdAt, "2026-10-09T16:37:15.000Z");
  assert.equal(issue.deadline, "2026-10-31T06:59:59.000Z");
  assert.equal(issue.itemId, "111111111111");
  assert.equal(issue.text, "DEFECTIVE_ITEM");
});

test("the seller has 3 business days, counted in Pacific time", () => {
  assert.equal(sellerDeadline("2026-09-17T14:43:37.000Z"), "2026-09-22"); // Thursday, over a weekend
  assert.equal(sellerDeadline("2026-06-16T06:13:23.000Z"), "2026-06-18"); // still Monday in California
  assert.equal(sellerDeadline(null), null);
});

test("open item-not-received requests are flagged and closed ones are not", async () => {
  const row = (inquiryId, inquiryStatusEnum) => ({
    inquiryId, inquiryStatusEnum, itemId: 1, buyer: "b", creationDate: { value: "2026-12-14T18:00:00.000Z" },
    respondByDate: { value: "2027-01-14T07:00:00.000Z" },
  });
  const found = await fetchInquiries({ token: "t", now: NOW, request: async () => ok({ members: [row(1, "OPEN"), row(2, "CLOSED")] }) });
  assert.deepEqual(found.map((i) => [i.externalId, i.deadline]), [["inquiry:1", "2026-12-17"]]);
  assert.equal("buyer" in found[0], false);
  assert.match(whatToDo(found[0]), /Last day: 2026-12-17.*does not stop the clock/);
});

test("a lost case is flagged only while it can be appealed", async () => {
  const detail = {
    caseId: "9", itemId: "1", sellerOutcome: "LOSE", appealDetails: { eligibleForAppeal: true },
    lastModifiedDate: { value: "2026-12-11T08:33:33.000Z" },
  };
  assert.equal(appealIssue(detail, NOW).deadline, "2027-01-10");
  assert.equal(appealIssue(detail, Date.parse("2027-02-01")), null);
  assert.equal(appealIssue({ ...detail, sellerOutcome: "WIN" }, NOW), null);
  assert.equal(appealIssue({ ...detail, appealDetails: { eligibleForAppeal: false } }, NOW), null);
  const asked = [];
  const found = await fetchCases({
    token: "t",
    now: NOW,
    request: async (url) => {
      asked.push(String(url));
      if (!String(url).includes("/search")) return ok(detail);
      return ok({ members: [
        { caseId: 9, caseStatusEnum: "CLOSED", lastModifiedDate: detail.lastModifiedDate },
        { caseId: 8, caseStatusEnum: "CS_CLOSED", lastModifiedDate: { value: "2026-09-23T07:31:04.000Z" } },
      ] });
    },
  });
  assert.deepEqual(found.map((i) => i.externalId), ["appeal:9"]);
  assert.equal(asked.length, 2); // the old closed case is not looked up
});

test("only shipped orders with no tracking number are flagged", async () => {
  const order = (orderId, orderFulfillmentStatus, ids) => ({
    orderId, orderFulfillmentStatus, creationDate: "2026-12-09T00:00:00.000Z", buyer: { username: "sneaky" },
    fulfillmentHrefs: ids.map((id) => `https://api.ebay.com/sell/fulfillment/v1/order/${orderId}/shipping_fulfillment/${id}`),
    lineItems: [{ legacyItemId: "1", title: "Powder" }],
  });
  const found = await fetchUntracked({
    token: "t",
    now: NOW,
    request: async () => ok({ orders: [order("A", "FULFILLED", ["999"]), order("B", "FULFILLED", ["9400108"]), order("C", "NOT_STARTED", [])] }),
  });
  assert.deepEqual(found.map((i) => [i.externalId, i.title]), [["untracked:A", "Powder"]]);
  assert.doesNotMatch(JSON.stringify(found), /sneaky/);
});

test("the live report carries no buyer words and says when a source failed", () => {
  const out = issuesReport({
    notes: ["returns: HTTP 500"],
    issues: [{ kind: "feedback", externalId: "77", itemId: "1", title: null, text: "buyer wrote this", buyer: "sneaky", deadline: null }],
  });
  assert.equal(out.complete, false);
  assert.deepEqual(out.issues[0].id, "feedback:77");
  assert.equal(out.issues[0].title, "eBay item 1");
  assert.doesNotMatch(JSON.stringify(out), /sneaky|buyer wrote this/);
});
