"use strict";
// lib/shippo.js
// The one place that talks to Shippo. A shipment is created with the order's
// real address and the catalog parcel so the rates that come back are the
// rates the account will actually pay across its active carriers (USPS, UPS,
// FedEx, DHL). Buying is a separate call and only happens from the owner's
// explicit approve. Tests inject `request`; the live API is never touched by
// the test suite.
const BASE = "https://api.goshippo.com";

const round2 = (n) => Math.round(n * 100) / 100;

function shippoHeaders(token) {
  return {
    Authorization: `ShippoToken ${token}`,
    "Content-Type": "application/json",
    Accept: "application/json",
  };
}

async function shippoPost(path, body, { token, request = fetch } = {}) {
  if (!token) throw Error("Shippo is not connected.");
  const res = await request(`${BASE}${path}`, {
    method: "POST",
    headers: shippoHeaders(token),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    const detail = shippoMessages(json) || `HTTP ${res.status}`;
    throw Error(`Shippo ${path.slice(1)} failed: ${detail}`);
  }
  return json;
}

async function shippoGet(path, { token, request = fetch } = {}) {
  if (!token) throw Error("Shippo is not connected.");
  const res = await request(`${BASE}${path}`, {
    headers: shippoHeaders(token),
    signal: AbortSignal.timeout(30000),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw Error(`Shippo ${path.slice(1)} failed: ${shippoMessages(json) || `HTTP ${res.status}`}`);
  return json;
}

/** Shippo error arrays are a list of {code,message}; keep the human part. */
function shippoMessages(json) {
  const rows = Array.isArray(json?.messages) ? json.messages : [];
  const parts = rows.map((m) => String(m?.message || m?.code || "").trim()).filter(Boolean);
  if (parts.length) return parts.join("; ");
  const result = json?.result === "ERROR" ? String(json?.status || "").trim() : "";
  return result;
}

/** Clean the catalog/owner-supplied sender address, or null when unusable. */
function senderAddress(env = process.env) {
  let raw = null;
  try {
    raw = env.SHIPPO_ADDRESS_FROM ? JSON.parse(env.SHIPPO_ADDRESS_FROM) : null;
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const str = (v) => String(v ?? "").trim();
  const address = {
    name: str(raw.name),
    street1: str(raw.street1),
    city: str(raw.city),
    state: str(raw.state),
    zip: str(raw.zip),
    country: str(raw.country) || "US",
  };
  if (str(raw.company)) address.company = str(raw.company);
  if (str(raw.street2)) address.street2 = str(raw.street2);
  if (!address.name || !address.street1 || !address.city || !address.state || !address.zip) return null;
  return address;
}

/** The order's ship-to, straight from the stored order row. */
function addressToFromOrder(order) {
  const str = (v) => String(v ?? "").trim();
  const address = {
    name: str(order.buyer_name) || `Order ${str(order.marketplace_order_id)}`,
    street1: str(order.ship_address_line1),
    city: str(order.ship_address_city),
    state: str(order.ship_address_state),
    zip: str(order.ship_address_postal_code),
    country: str(order.ship_address_country) || "US",
  };
  if (str(order.ship_address_line2)) address.street2 = str(order.ship_address_line2);
  if (!address.street1 || !address.city || !address.zip) return null;
  return address;
}

/** One parcel per shipment. Weight is the catalog's pounds, dimensions inches. */
function parcelBody(parcel) {
  return {
    weight: round2(Number(parcel.weightLb)),
    mass_unit: "lb",
    length: round2(Number(parcel.lengthIn)),
    width: round2(Number(parcel.widthIn)),
    height: round2(Number(parcel.heightIn)),
    distance_unit: "in",
  };
}

/** USD rates with real ids only; non-USD offers are excluded everywhere. */
function normalizeRates(shipment) {
  const rows = Array.isArray(shipment?.rates) ? shipment.rates : [];
  return rows
    .map((rate) => ({
      id: String(rate?.object_id || "").trim(),
      provider: String(rate?.provider || "").trim(),
      service: String(rate?.servicelevel?.name || rate?.service || "").trim(),
      amount: Number(rate?.amount),
      currency: String(rate?.currency || "")
        .trim()
        .toUpperCase(),
      days: Number(rate?.estimated_days),
      carrierAccount: String(rate?.carrier_account || "").trim(),
    }))
    .filter(
      (rate) =>
        rate.id &&
        rate.provider &&
        Number.isFinite(rate.amount) &&
        rate.amount > 0 &&
        rate.currency === "USD" &&
        Number.isFinite(rate.days) &&
        rate.days >= 0,
    )
    .sort((a, b) => a.amount - b.amount || a.days - b.days || a.provider.localeCompare(b.provider));
}

/**
 * Cheapest rate that still gets there by eBay's latest delivery date. Takes
 * the normalized rate list createShipment returns. With no promise on record
 * the cheapest is shown and the plan says the promise is unknown rather than
 * inventing one.
 */
function pickRate(normalized, { maxDeliveryDate, now = Date.now() } = {}) {
  const usable = (Array.isArray(normalized) ? normalized : []).filter(
    (rate) => rate && rate.id && Number.isFinite(rate.amount) && rate.amount > 0,
  );
  if (!usable.length) return null;
  const promise = maxDeliveryDate ? Date.parse(maxDeliveryDate) : Number.NaN;
  if (!Number.isFinite(promise)) return { rate: usable[0], promiseKnown: false };
  const onTime = usable.filter((rate) => Number.isFinite(rate.days) && now + rate.days * 86400000 <= promise);
  return { rate: onTime[0] || usable[0], promiseKnown: true, lateOptions: usable.length - onTime.length };
}

/** Real rates for one shipment; `async:false` returns them in the same call. */
async function createShipment({ token, addressFrom, addressTo, parcel, request, env = process.env } = {}) {
  const shipment = await shippoPost(
    "/shipments",
    { async: false, address_from: addressFrom, address_to: addressTo, parcel: parcelBody(parcel) },
    { token, request },
  );
  return {
    shipmentId: String(shipment?.object_id || ""),
    rates: normalizeRates(shipment),
    messages: shippoMessages(shipment),
  };
}

/** Buys one rate. Synchronous purchase returns the label right away. */
async function buyLabel({ token, rateId, request, labelFileType = "PDF_4x6" } = {}) {
  if (!rateId) throw Error("No Shippo rate to buy.");
  const transaction = await shippoPost(
    "/transactions",
    { rate: rateId, label_file_type: labelFileType, async: false },
    { token, request },
  );
  const bought = normalizeTransaction(transaction);
  if (bought.status === "ERROR")
    throw Error(`Shippo label purchase failed: ${bought.error || "unknown error"}`);
  if (bought.status !== "SUCCESS")
    throw Error(
      `Shippo is still creating the label (${bought.status}); check the Shippo dashboard before retrying.`,
    );
  return bought;
}

function normalizeTransaction(transaction) {
  const messages = shippoMessages(transaction);
  return {
    transactionId: String(transaction?.object_id || ""),
    status: String(transaction?.status || "")
      .trim()
      .toUpperCase(),
    trackingNumber: String(transaction?.tracking_number || "").trim() || null,
    trackingUrl: String(transaction?.tracking_url_provider || "").trim() || null,
    labelUrl: String(transaction?.label_url || "").trim() || null,
    error: messages || null,
  };
}

/** Poll one transaction (used only when a purchase comes back unfinished). */
async function getTransaction({ token, transactionId, request } = {}) {
  return normalizeTransaction(await shippoGet(`/transactions/${transactionId}`, { token, request }));
}

module.exports = {
  BASE,
  addressToFromOrder,
  buyLabel,
  createShipment,
  getTransaction,
  normalizeRates,
  normalizeTransaction,
  parcelBody,
  pickRate,
  senderAddress,
  shippoHeaders,
};
