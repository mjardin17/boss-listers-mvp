"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  fetchCases,
  fetchReturns,
  normalizeCase,
  parseCases,
  parseFeedbackXml,
  parseReturns,
  normalizeReturn,
  review,
  sanitize,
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
  assert.match(calls[0].url, /post-order\/v2\/return\/search\?return_state=ALL_OPEN/);
  assert.equal(calls[0].headers["X-EBAY-API-MARKETPLACE-ID"], "EBAY_US");
  await fetchCases({
    token: "tok",
    request: async (url) => {
      calls.push({ url: String(url) });
      return { ok: true, status: 200, json: async () => ({ members: [caseMember] }) };
    },
  });
  assert.match(calls[1].url, /post-order\/v2\/casemanagement\/search\?case_status_filter=OPEN/);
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
  assert.deepEqual(calls, ["Bearer stale-token", "Bearer fresh-token"]);
});

test("review flags each new issue once with an approval, and never re-flags", async () => {
  const options = {
    token: "tok",
    request: async (url) => ({
      ok: true,
      status: 200,
      json: async () =>
        String(url).includes("casemanagement") ? { members: [caseMember] } : { members: [returnMember] },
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
