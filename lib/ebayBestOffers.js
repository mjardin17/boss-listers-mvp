// eBay Trading API Best Offers. Pure parsing/normalization is kept separate so
// the live routes and inline fixture tests exercise the same response shape.
const { XMLParser } = require("fast-xml-parser");

const NS = "urn:ebay:apis:eBLBaseComponents";
const COMPATIBILITY = "1155";
const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_" });
const array = (value) => value == null ? [] : Array.isArray(value) ? value : [value];
const text = (value) => value && typeof value === "object" && "#text" in value ? value["#text"] : value;
const number = (value) => {
  const parsed = Number(text(value));
  return Number.isFinite(parsed) ? parsed : null;
};
const escapeXml = (value) => String(value).replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]);

function tradingHeaders(callName, token) {
  return {
    "Content-Type": "text/xml",
    "X-EBAY-API-SITEID": "0",
    "X-EBAY-API-COMPATIBILITY-LEVEL": COMPATIBILITY,
    "X-EBAY-API-CALL-NAME": callName,
    "X-EBAY-API-IAF-TOKEN": token,
  };
}

function parseTradingResponse(xml, responseName) {
  const response = parser.parse(String(xml || ""))?.[responseName];
  if (!response) throw new Error("eBay returned an unexpected Trading API response.");
  if (response.Ack === "Failure") {
    const errors = array(response.Errors).map((e) => e.LongMessage || e.ShortMessage).filter(Boolean);
    throw new Error(errors[0] || `eBay ${responseName.replace("Response", "")} failed.`);
  }
  return response;
}

function normalizeBestOffer(offer) {
  if (!offer || typeof offer !== "object") return null;
  const item = array(offer.Item)[0] || offer.Item || {};
  const price = number(offer.Price ?? offer.BestOfferPrice);
  const quantity = number(offer.Quantity) || 1;
  const itemId = String(offer.ItemID || item.ItemID || "");
  const bestOfferId = String(offer.BestOfferID || "");
  if (!/^\d{6,20}$/.test(itemId) || !bestOfferId || price == null || price <= 0) return null;
  return {
    bestOfferId,
    itemId,
    price,
    quantity,
    buyer: String(offer.Buyer?.UserID || offer.Buyer || "Buyer"),
    status: String(offer.Status || "Pending"),
    title: String(item.Title || offer.Title || ""),
    currency: String(offer.Price?.["@_currencyID"] || offer.BestOfferPrice?.["@_currencyID"] || "USD"),
  };
}

function parseBestOffersResponse(xml) {
  const response = parseTradingResponse(xml, "GetBestOffersResponse");
  const offers = array(response.BestOfferArray?.BestOffer).map(normalizeBestOffer).filter(Boolean);
  return {
    offers,
    totalPages: Math.max(1, Number(response.PaginationResult?.TotalNumberOfPages) || 1),
  };
}

function buildGetItemRequest(itemId) {
  if (!/^\d{6,20}$/.test(String(itemId || ""))) throw new Error("eBay listing ID is invalid.");
  return `<?xml version="1.0" encoding="utf-8"?><GetItemRequest xmlns="${NS}"><ItemID>${escapeXml(itemId)}</ItemID><DetailLevel>ReturnAll</DetailLevel></GetItemRequest>`;
}

async function fetchEbayItemDetails({ token, itemId, fetchImpl = fetch, env = process.env }) {
  if (!token) throw new Error("eBay is not connected.");
  const base = env.EBAY_ENVIRONMENT === "sandbox" ? "https://api.sandbox.ebay.com" : "https://api.ebay.com";
  const response = await fetchImpl(`${base}/ws/api.dll`, {
    method: "POST",
    headers: tradingHeaders("GetItem", token),
    body: buildGetItemRequest(itemId),
    signal: typeof AbortSignal !== "undefined" ? AbortSignal.timeout(20_000) : undefined,
  });
  const xml = await response.text();
  if (!response.ok) throw new Error(`eBay GetItem failed (HTTP ${response.status}).`);
  const result = parseTradingResponse(xml, "GetItemResponse");
  const item = result.Item || {};
  return {
    title: String(item.Title || "").trim() || null,
    price: number(item.SellingStatus?.CurrentPrice),
  };
}

function buildGetBestOffersRequest(itemId, page = 1, entriesPerPage = 100) {
  if (!/^\d{6,20}$/.test(String(itemId || ""))) throw new Error("eBay listing ID is invalid.");
  return `<?xml version="1.0" encoding="utf-8"?><GetBestOffersRequest xmlns="${NS}"><ItemID>${escapeXml(itemId)}</ItemID><BestOfferStatus>Pending</BestOfferStatus><Pagination><EntriesPerPage>${entriesPerPage}</EntriesPerPage><PageNumber>${page}</PageNumber></Pagination></GetBestOffersRequest>`;
}

async function fetchOpenBestOffers({ token, itemIds, fetchImpl = fetch, env = process.env, maxPages = 5, concurrency = 5 }) {
  if (!token) throw new Error("eBay is not connected.");
  const ids = [...new Set((itemIds || []).map(String).filter((id) => /^\d{6,20}$/.test(id)))];
  const base = env.EBAY_ENVIRONMENT === "sandbox" ? "https://api.sandbox.ebay.com" : "https://api.ebay.com";
  const byItem = new Array(ids.length);
  let nextIndex = 0;
  async function worker() {
    while (nextIndex < ids.length) {
      const index = nextIndex++;
      const itemId = ids[index];
      const offers = [];
      for (let page = 1; page <= maxPages; page += 1) {
        const response = await fetchImpl(`${base}/ws/api.dll`, {
          method: "POST",
          headers: tradingHeaders("GetBestOffers", token),
          body: buildGetBestOffersRequest(itemId, page),
          signal: typeof AbortSignal !== "undefined" ? AbortSignal.timeout(20_000) : undefined,
        });
        const xml = await response.text();
        if (!response.ok) throw new Error(`eBay GetBestOffers failed (HTTP ${response.status}).`);
        const result = parseBestOffersResponse(xml);
        offers.push(...result.offers.filter((offer) => offer.itemId === itemId));
        if (page >= result.totalPages) break;
      }
      byItem[index] = offers;
    }
  }
  await Promise.all(Array.from({ length: Math.min(Math.max(1, concurrency), ids.length) }, worker));
  return byItem.flat();
}

function isExplicitlyConfirmed(body) {
  return body?.confirmed === true;
}

function decisionPrice({ action, offer, counterPrice }) {
  if (!offer || !["accept", "decline", "counter"].includes(action)) return null;
  if (action !== "counter") return null;
  const amount = Number(counterPrice);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1000000) return null;
  return Math.round(amount * 100) / 100;
}

function buildRespondToBestOfferRequest({ action, offer, counterPrice }) {
  const normalizedAction = String(action || "").toLowerCase();
  if (!offer || !/^\d{6,20}$/.test(String(offer.itemId || "")) || !String(offer.bestOfferId || "")) {
    throw new Error("The offer is missing a valid eBay item or offer ID.");
  }
  const price = decisionPrice({ action: normalizedAction, offer, counterPrice });
  if (!["accept", "decline", "counter"].includes(normalizedAction) || (normalizedAction === "counter" && price == null)) {
    throw new Error("Choose accept, decline, or a valid counter price.");
  }
  const apiAction = { accept: "Accept", decline: "Decline", counter: "Counter" }[normalizedAction];
  const counterXml = normalizedAction === "counter"
    ? `<CounterOffer><Price currencyID="${escapeXml(offer.currency || "USD")}">${price.toFixed(2)}</Price><Quantity>${Math.max(1, Math.floor(Number(offer.quantity) || 1))}</Quantity></CounterOffer>`
    : "";
  return `<?xml version="1.0" encoding="utf-8"?><RespondToBestOfferRequest xmlns="${NS}"><ItemID>${escapeXml(offer.itemId)}</ItemID><BestOfferID>${escapeXml(offer.bestOfferId)}</BestOfferID><BestOfferAction>${apiAction}</BestOfferAction>${counterXml}</RespondToBestOfferRequest>`;
}

async function respondToBestOffer({ token, offer, action, counterPrice, fetchImpl = fetch, env = process.env }) {
  if (!token) throw new Error("eBay is not connected.");
  const base = env.EBAY_ENVIRONMENT === "sandbox" ? "https://api.sandbox.ebay.com" : "https://api.ebay.com";
  const body = buildRespondToBestOfferRequest({ action, offer, counterPrice });
  const response = await fetchImpl(`${base}/ws/api.dll`, {
    method: "POST",
    headers: tradingHeaders("RespondToBestOffer", token),
    body,
    signal: typeof AbortSignal !== "undefined" ? AbortSignal.timeout(20_000) : undefined,
  });
  const xml = await response.text();
  if (!response.ok) throw new Error(`eBay RespondToBestOffer failed (HTTP ${response.status}).`);
  const result = parseTradingResponse(xml, "RespondToBestOfferResponse");
  return { success: result.Ack === "Success" || result.Ack === "Warning", ack: String(result.Ack || "Success") };
}

function suggestCounter({ soldComps, buyerOffer, listPrice, itemCost }) {
  const sold = Number(soldComps?.median ?? soldComps?.range?.midpoint);
  if (!Number.isFinite(sold) || sold <= 0 || !(Number(soldComps?.count || soldComps?.soldCount || soldComps?.range?.sampleSize) > 0)) return null;
  const buyer = Number(buyerOffer);
  const ask = Number(listPrice);
  const cost = Number(itemCost);
  let suggested = sold;
  if (Number.isFinite(ask) && ask > 0) {
    if (Number.isFinite(cost) && cost > ask) return null;
    suggested = Math.min(suggested, ask);
  }
  if (Number.isFinite(cost) && cost > 0) suggested = Math.max(suggested, cost);
  if (Number.isFinite(buyer) && buyer > 0 && suggested <= buyer) return null;
  return Math.round(suggested * 100) / 100;
}

module.exports = {
  buildGetBestOffersRequest,
  buildGetItemRequest,
  buildRespondToBestOfferRequest,
  decisionPrice,
  fetchEbayItemDetails,
  fetchOpenBestOffers,
  isExplicitlyConfirmed,
  normalizeBestOffer,
  parseBestOffersResponse,
  parseTradingResponse,
  respondToBestOffer,
  suggestCounter,
  tradingHeaders,
};
