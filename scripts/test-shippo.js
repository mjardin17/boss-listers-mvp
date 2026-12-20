"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  addressToFromOrder,
  buyLabel,
  createShipment,
  normalizeRates,
  parcelBody,
  pickRate,
  senderAddress,
} = require("../lib/shippo");

const RATE = (id, provider, amount, days, currency = "USD", service = "Priority Mail") => ({
  object_id: id,
  provider,
  amount: String(amount),
  currency,
  estimated_days: days,
  servicelevel: { name: service },
  carrier_account: `acct-${provider}`,
});

const SHIPMENT = {
  object_id: "shp-1",
  status: "SUCCESS",
  rates: [
    RATE("rate-usps", "USPS", 8.1, 2),
    RATE("rate-ups", "UPS", 9.75, 1),
    RATE("rate-fedex", "FedEx", 7.2, 4),
    RATE("rate-dp", "Deutsche Post", 5, 6, "EUR"),
    { provider: "USPS", amount: "1", currency: "USD" },
  ],
  messages: [],
};

const promiseIn = (days) => new Date(Date.now() + days * 86400000).toISOString();

test("a shipment posts the order address and the catalog parcel to Shippo", async () => {
  const seen = [];
  const out = await createShipment({
    token: "ship-tok",
    addressFrom: {
      name: "Josh",
      street1: "1 Main St",
      city: "New Bedford",
      state: "MA",
      zip: "02740",
      country: "US",
    },
    addressTo: {
      name: "Ann Buyer",
      street1: "9 Elm St",
      city: "Boston",
      state: "MA",
      zip: "02118",
      country: "US",
    },
    parcel: { weightLb: 1.5, lengthIn: 9, widthIn: 6, heightIn: 4 },
    request: async (url, init) => {
      seen.push({ url: String(url), init });
      return { ok: true, status: 200, text: async () => JSON.stringify(SHIPMENT) };
    },
  });
  assert.equal(seen[0].url, "https://api.goshippo.com/shipments");
  assert.equal(seen[0].init.headers.Authorization, "ShippoToken ship-tok");
  const body = JSON.parse(seen[0].init.body);
  assert.equal(body.async, false);
  assert.deepEqual(body.parcel, {
    weight: 1.5,
    mass_unit: "lb",
    length: 9,
    width: 6,
    height: 4,
    distance_unit: "in",
  });
  assert.deepEqual(body.address_to, {
    name: "Ann Buyer",
    street1: "9 Elm St",
    city: "Boston",
    state: "MA",
    zip: "02118",
    country: "US",
  });
  assert.equal(out.shipmentId, "shp-1");
  assert.deepEqual(
    out.rates.map((r) => `${r.id}|${r.provider}|${r.amount}|${r.days}`),
    ["rate-fedex|FedEx|7.2|4", "rate-usps|USPS|8.1|2", "rate-ups|UPS|9.75|1"],
  );
});

test("only real USD rates with ids are usable, and the pick meets the promise", () => {
  const normalized = normalizeRates(SHIPMENT);
  assert.deepEqual(normalized.length, 3);
  const meeting = pickRate(normalized, { maxDeliveryDate: promiseIn(3) });
  assert.equal(meeting.promiseKnown, true);
  assert.equal(meeting.rate.id, "rate-usps");
  assert.equal(meeting.lateOptions, 1);
  const unknown = pickRate(normalized, {});
  assert.equal(unknown.promiseKnown, false);
  assert.equal(unknown.rate.id, "rate-fedex");
  assert.equal(pickRate([], {}), null);
});

test("buying posts the chosen rate and reports the real transaction", async () => {
  const seen = [];
  const out = await buyLabel({
    token: "ship-tok",
    rateId: "rate-usps",
    request: async (url, init) => {
      seen.push({ url: String(url), body: JSON.parse(init.body) });
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            object_id: "trn-9",
            status: "SUCCESS",
            tracking_number: "94001",
            tracking_url_provider: "https://t/94001",
            label_url: "https://l/94001.pdf",
          }),
      };
    },
  });
  assert.equal(seen[0].url, "https://api.goshippo.com/transactions");
  assert.deepEqual(seen[0].body, { rate: "rate-usps", label_file_type: "PDF_4x6", async: false });
  assert.deepEqual(out, {
    transactionId: "trn-9",
    status: "SUCCESS",
    trackingNumber: "94001",
    trackingUrl: "https://t/94001",
    labelUrl: "https://l/94001.pdf",
    error: null,
  });
  const failed = buyLabel({
    token: "ship-tok",
    rateId: "rate-usps",
    request: async () => ({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          object_id: "trn-0",
          status: "ERROR",
          messages: [{ message: "Carrier account inactive" }],
        }),
    }),
  });
  await assert.rejects(failed, /Carrier account inactive/);
  const waiting = buyLabel({
    token: "ship-tok",
    rateId: "rate-usps",
    request: async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ object_id: "trn-1", status: "WAITING" }),
    }),
  });
  await assert.rejects(waiting, /still creating the label/);
  const http = buyLabel({
    token: "ship-tok",
    rateId: "rate-usps",
    request: async () => ({
      ok: false,
      status: 402,
      text: async () => JSON.stringify({ messages: [{ message: "No funds" }] }),
    }),
  });
  await assert.rejects(http, /transactions failed: No funds/);
});

test("the sender address comes from settings and stays null when unusable", () => {
  const good = {
    SHIPPO_ADDRESS_FROM: JSON.stringify({
      name: "Josh",
      street1: "1 Main St",
      city: "New Bedford",
      state: "MA",
      zip: "02740",
    }),
  };
  assert.deepEqual(senderAddress(good), {
    name: "Josh",
    street1: "1 Main St",
    city: "New Bedford",
    state: "MA",
    zip: "02740",
    country: "US",
  });
  const withExtra = {
    SHIPPO_ADDRESS_FROM: JSON.stringify({
      name: "Josh",
      company: "Outpost",
      street1: "1 Main St",
      street2: "Suite 2",
      city: "New Bedford",
      state: "MA",
      zip: "02740",
      country: "US",
    }),
  };
  assert.deepEqual(senderAddress(withExtra), {
    name: "Josh",
    company: "Outpost",
    street1: "1 Main St",
    street2: "Suite 2",
    city: "New Bedford",
    state: "MA",
    zip: "02740",
    country: "US",
  });
  assert.equal(senderAddress({}), null);
  assert.equal(senderAddress({ SHIPPO_ADDRESS_FROM: "not json" }), null);
  assert.equal(senderAddress({ SHIPPO_ADDRESS_FROM: JSON.stringify({ name: "Josh" }) }), null);
});

test("the ship-to comes from the stored order row or the plan is refused", () => {
  const order = {
    buyer_name: "Ann Buyer",
    marketplace_order_id: "19-1",
    ship_address_line1: "9 Elm St",
    ship_address_city: "Boston",
    ship_address_state: "MA",
    ship_address_postal_code: "02118",
    ship_address_country: "US",
  };
  assert.deepEqual(addressToFromOrder(order), {
    name: "Ann Buyer",
    street1: "9 Elm St",
    city: "Boston",
    state: "MA",
    zip: "02118",
    country: "US",
  });
  assert.equal(addressToFromOrder({ ...order, ship_address_line1: null, buyer_name: null }), null);
  assert.equal(parcelBody({ weightLb: 2, lengthIn: 8, widthIn: 5, heightIn: 3 }).mass_unit, "lb");
});
