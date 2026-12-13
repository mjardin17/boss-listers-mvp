"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { configure, decideOffer, runCheck, validAcceptPrice } = require("../lib/buddy/offerResponder");

const bestOffersXml = `<?xml version="1.0" encoding="utf-8"?><GetBestOffersResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack><PaginationResult><TotalNumberOfPages>1</TotalNumberOfPages></PaginationResult><BestOfferArray><BestOffer><BestOfferID>555</BestOfferID><ItemID>111111111111</ItemID><Price currencyID="USD">19.00</Price><Quantity>1</Quantity><Status>Pending</Status><Buyer><UserID>buyer1</UserID></Buyer><Item><Title>Blue Racer</Title></Item></BestOffer></BestOfferArray></GetBestOffersResponse>`;

const product = {
  id: "p1",
  sku: "car-blue",
  title: "Blue Racer",
  category: "Diecast",
  cost: 6,
  price: 25,
  quantity: 3,
  reserved_quantity: 0,
  status: "active",
  published: true,
  condition: "Used",
  updated_at: "2026-12-01T00:00:00Z",
  created_at: "2026-09-01T00:00:00Z",
};
const listing = {
  id: "e1",
  product_id: "p1",
  marketplace: "ebay",
  status: "active",
  listing_id: "111111111111",
  listed_price: 25,
  created_at: "2026-10-01",
};

test("accept prices must be real positive amounts", () => {
  assert.equal(validAcceptPrice(19.5), true);
  assert.equal(validAcceptPrice(0), false);
  assert.equal(validAcceptPrice(-5), false);
  assert.equal(validAcceptPrice(12.345), false);
  assert.equal(validAcceptPrice(Number.NaN), false);
});

test("decideOffer: accept at or above, counter between floor and price, decline below floor", () => {
  const accept = decideOffer({ buyerPrice: 23, acceptPrice: 23, floor: 20.34 });
  assert.equal(accept.action, "accept");
  assert.match(accept.reason, /meets your accept price/);
  assert.equal(decideOffer({ buyerPrice: 24, acceptPrice: 23, floor: 20.34 }).action, "accept");
  const counter = decideOffer({ buyerPrice: 22, acceptPrice: 23, floor: 20.34 });
  assert.equal(counter.action, "counter");
  assert.equal(counter.counterPrice, 22.5);
  assert.match(counter.reason, /countered at \$22\.50/);
  assert.match(counter.reason, /above the \$20\.34 margin floor/);
  const clamped = decideOffer({ buyerPrice: 20.5, acceptPrice: 23, floor: 20.34 });
  assert.equal(clamped.action, "counter");
  assert.equal(clamped.counterPrice, 21.75);
  assert.equal(decideOffer({ buyerPrice: 19, acceptPrice: 23, floor: 20.34 }).action, "decline");
  assert.match(decideOffer({ buyerPrice: 19, acceptPrice: 23, floor: 20.34 }).reason, /declined/);
  const rounding = decideOffer({ buyerPrice: 19.99, acceptPrice: 20, floor: 18 });
  assert.equal(rounding.action, "counter");
  assert.equal(rounding.counterPrice, 19.99);
  const noFloor = decideOffer({ buyerPrice: 22, acceptPrice: 23, floor: null });
  assert.equal(noFloor.action, "skip");
  assert.match(noFloor.reason, /No margin floor/);
  const backwards = decideOffer({ buyerPrice: 22, acceptPrice: 19, floor: 20.34 });
  assert.equal(backwards.action, "skip");
  assert.match(backwards.reason, /at or below the/);
  assert.equal(decideOffer({ buyerPrice: 22, acceptPrice: 0, floor: 20.34 }).action, "skip");
});

function fakeDb({
  margin = 25,
  rules = [],
  priorActions = [],
  products = [product],
  listings = [listing],
  posts = [],
} = {}) {
  const inserted = [];
  return {
    inserted,
    from(table) {
      const builder = {
        data:
          table === "offer_actions"
            ? priorActions
            : table === "offer_rules"
              ? rules
              : table === "pricing_settings"
                ? margin == null
                  ? []
                  : [{ margin_pct: margin }]
                : [],
        select() {
          return builder;
        },
        eq() {
          return builder;
        },
        in() {
          return builder;
        },
        neq() {
          return builder;
        },
        order() {
          return builder;
        },
        maybeSingle() {
          return {
            data: table === "pricing_settings" && margin != null ? { margin_pct: margin } : null,
            error: null,
          };
        },
        range() {
          return {
            data:
              table === "products"
                ? products
                : table === "marketplace_listings"
                  ? listings
                  : table === "morning_listing_posts"
                    ? posts
                    : builder.data,
          };
        },
        upsert(rows) {
          if (Array.isArray(rows)) inserted.push(...rows);
          else inserted.push(rows);
          return { data: rows, error: null };
        },
        insert(row) {
          inserted.push(row);
          return { data: row, error: null };
        },
      };
      return builder;
    },
  };
}

test("runCheck refuses to act without a margin, without rules, or without a live listing", async () => {
  const calls = [];
  const request = async (url, init) => {
    calls.push({ url: String(url), init });
    return { ok: true, status: 200, text: async () => bestOffersXml };
  };
  const noMargin = await runCheck(fakeDb({ margin: null }), "owner", { token: "tok", request });
  assert.match(noMargin.detail, /rules are off until you set a minimum margin/);
  assert.deepEqual(calls, []);
  const noRules = await runCheck(fakeDb({ rules: [] }), "owner", { token: "tok", request });
  assert.match(noRules.detail, /No Best Offer rules are turned on/);
  assert.deepEqual(calls, []);
  const rulesOff = await runCheck(
    fakeDb({ rules: [{ sku: "car-blue", accept_price: 23, enabled: false }] }),
    "owner",
    { token: "tok", request },
  );
  assert.match(rulesOff.detail, /turned on/);
  assert.deepEqual(calls, []);
  const noListing = await runCheck(
    fakeDb({ rules: [{ sku: "car-blue", accept_price: 23, enabled: true }], listings: [] }),
    "owner",
    { token: "tok", request },
  );
  assert.match(noListing.detail, /none of those items has a live eBay listing/);
  assert.deepEqual(calls, []);
  const broken = await runCheck(
    fakeDb({ rules: [{ sku: "car-blue", accept_price: 23, enabled: true }] }),
    "owner",
    {
      token: "tok",
      request: async () => ({ ok: false, status: 401, text: async () => "" }),
    },
  );
  assert.match(broken.detail, /Pending offers could not be read/);
});

test("runCheck accepts, counters, declines and logs every action with its reason", async () => {
  const sent = [];
  const rules = [{ sku: "car-blue", accept_price: 23, enabled: true }];
  const db = fakeDb({ rules, priorActions: [] });
  const offersXml = `<?xml version="1.0" encoding="utf-8"?><GetBestOffersResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack><PaginationResult><TotalNumberOfPages>1</TotalNumberOfPages></PaginationResult><BestOfferArray>${[
    19, 22, 23,
  ]
    .map(
      (price) =>
        `<BestOffer><BestOfferID>5${price}</BestOfferID><ItemID>111111111111</ItemID><Price currencyID="USD">${price}.00</Price><Quantity>1</Quantity><Status>Pending</Status><Buyer><UserID>buyer1</UserID></Buyer><Item><Title>Blue Racer</Title></Item></BestOffer>`,
    )
    .join("")}</BestOfferArray></GetBestOffersResponse>`;
  const out = await runCheck(db, "owner", {
    token: "tok",
    request: async (url, init) => {
      if (String(init?.headers?.["X-EBAY-API-CALL-NAME"]) === "RespondToBestOffer") {
        sent.push(String(init.body));
        return {
          ok: true,
          status: 200,
          text: async () =>
            `<?xml version="1.0"?><RespondToBestOfferResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack></RespondToBestOfferResponse>`,
        };
      }
      return { ok: true, status: 200, text: async () => offersXml };
    },
  });
  assert.equal(sent.length, 3);
  assert.match(sent[0], /BestOfferAction>Decline/);
  assert.match(sent[1], /BestOfferAction>Counter/);
  assert.match(sent[1], /22\.50/);
  assert.match(sent[2], /BestOfferAction>Accept/);
  assert.deepEqual(
    db.inserted.map((row) => [row.action, row.buyer_price, row.counter_price, row.outcome]),
    [
      ["decline", 19, null, "done"],
      ["counter", 22, 22.5, "done"],
      ["accept", 23, null, "done"],
    ],
  );
  assert.match(db.inserted[0].reason, /declined/);
  assert.match(out.detail, /3 actions taken, 0 failed/);
  assert.match(out.detail, /Floor at 25% margin/);
  const replay = await runCheck(
    fakeDb({
      rules,
      priorActions: db.inserted.map((row) => ({
        offer_id: row.offer_id,
        buyer_price: row.buyer_price,
        outcome: "done",
      })),
    }),
    "owner",
    {
      token: "tok",
      request: async () => ({ ok: true, status: 200, text: async () => offersXml }),
    },
  );
  assert.match(replay.detail, /0 actions taken/);
});

test("dry run decides every offer but never touches eBay or the log", async () => {
  const sent = [];
  const db = fakeDb({ rules: [{ sku: "car-blue", accept_price: 23, enabled: true }] });
  const out = await runCheck(db, "owner", {
    token: "tok",
    dryRun: true,
    request: async (url, init) => {
      if (String(init?.headers?.["X-EBAY-API-CALL-NAME"]) === "RespondToBestOffer") {
        sent.push(String(init.body));
        return {
          ok: true,
          status: 200,
          text: async () =>
            `<?xml version="1.0"?><RespondToBestOfferResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack></RespondToBestOfferResponse>`,
        };
      }
      return { ok: true, status: 200, text: async () => offersXmlFixture() };
    },
  });
  assert.deepEqual(sent, []);
  assert.deepEqual(db.inserted, []);
  assert.equal(out.performed, 0);
  assert.match(
    out.detail,
    /Dry run — would have accepted 1, countered 1, declined 1; nothing was sent and nothing was logged/,
  );
  // The live run over the same state still answers the same three offers.
  const live = await runCheck(
    fakeDb({ rules: [{ sku: "car-blue", accept_price: 23, enabled: true }] }),
    "owner",
    {
      token: "tok",
      request: async (url, init) => {
        if (String(init?.headers?.["X-EBAY-API-CALL-NAME"]) === "RespondToBestOffer") {
          sent.push(String(init.body));
          return {
            ok: true,
            status: 200,
            text: async () =>
              `<?xml version="1.0"?><RespondToBestOfferResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack></RespondToBestOfferResponse>`,
          };
        }
        return { ok: true, status: 200, text: async () => offersXmlFixture() };
      },
    },
  );
  assert.equal(live.performed, 3);
  assert.equal(sent.length, 3);
});

function offersXmlFixture() {
  return `<?xml version="1.0" encoding="utf-8"?><GetBestOffersResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack><PaginationResult><TotalNumberOfPages>1</TotalNumberOfPages></PaginationResult><BestOfferArray>${[
    19, 22, 23,
  ]
    .map(
      (price) =>
        `<BestOffer><BestOfferID>5${price}</BestOfferID><ItemID>111111111111</ItemID><Price currencyID="USD">${price}.00</Price><Quantity>1</Quantity><Status>Pending</Status><Buyer><UserID>buyer1</UserID></Buyer><Item><Title>Blue Racer</Title></Item></BestOffer>`,
    )
    .join("")}</BestOfferArray></GetBestOffersResponse>`;
}

test("a failed eBay response is logged as failed, not hidden", async () => {
  const db = fakeDb({ rules: [{ sku: "car-blue", accept_price: 23, enabled: true }] });
  const out = await runCheck(db, "owner", {
    token: "tok",
    request: async (url, init) => {
      if (String(init?.headers?.["X-EBAY-API-CALL-NAME"]) === "RespondToBestOffer") {
        return { ok: false, status: 500, text: async () => "" };
      }
      return { ok: true, status: 200, text: async () => bestOffersXml };
    },
  });
  assert.equal(db.inserted[0].outcome, "failed");
  assert.match(db.inserted[0].reason, /Seller Hub/);
  assert.match(out.detail, /0 actions taken, 1 failed/);
});

test("configure validates the SKU and price and stores the rule", async () => {
  const db = fakeDb();
  await configure(db, "owner", { sku: "car-blue", acceptPrice: 23.5, enabled: true });
  assert.deepEqual(db.inserted, [
    {
      tenant_id: "owner",
      sku: "car-blue",
      accept_price: 23.5,
      enabled: true,
      updated_at: db.inserted[0].updated_at,
    },
  ]);
  await assert.rejects(configure(db, "owner", { sku: "bad sku!", acceptPrice: 10 }), /real store SKU/);
  await assert.rejects(configure(db, "owner", { sku: "car-blue", acceptPrice: 0 }), /positive amount/);
});
