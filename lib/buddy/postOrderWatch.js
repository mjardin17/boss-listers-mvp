"use strict";
// lib/buddy/postOrderWatch.js
// Returns, cases, "item not received" requests, buyer cancel requests and
// negative feedback, flagged the day they appear. Reads the Post-Order return,
// inquiry, case and cancellation searches and the Trading API's feedback for
// the seller. A case eBay just decided against the seller is flagged too while
// it can still be appealed. Each issue carries what to do and the deadline
// eBay reported (or an honest "no due date returned").
//
// It also builds the two time-critical warnings the owner was missing when he
// lost two "item not received" cases: (1) a shipped order whose tracking a
// real source says has no carrier scan, warned at 24 and 72 hours after the
// ship time (ages in days, only for packages shipped in the last 21 days — or
// any age while that order has an open case), and (2) every open inquiry,
// return, case and buyer cancel request, warned when it opens and at 48, 24
// and 6 hours before eBay's own due date — each warning once.
//
// Scan state is never guessed. eBay's own data is read first: Trading API
// GetOrders returns Order.ShippingDetails.ShippingServiceOptions.
// ShippingPackageInfo.ActualDeliveryTime — "when the order was actually
// delivered to the buyer", only after delivery
// (https://developer.ebay.com/devzone/xml/docs/reference/ebay/types/ShippingPackageInfoType.html,
// call reference https://developer.ebay.com/devzone/xml/docs/reference/ebay/getorders.html).
// The Fulfillment API's shipping fulfillment read gives only
// shipmentTrackingNumber, shippedDate and shippingCarrierCode — no delivery
// time (https://developers.ebay.com/api-docs/sell/fulfillment/resources/order/shipping_fulfillment/methods/getShippingFulfillment).
// A delivered time stops every warning about that order and proves delivery.
// When no source really answers, no per-order warning is raised: one quiet
// line lists the recent packages whose scans cannot be checked. A real
// "no scan" answer from a configured source is the only thing that warns.
//
// This module only watches and flags — it never answers a case, refunds, or
// contacts a buyer.
const { tradingHeaders, parseTradingResponse } = require("../ebayBestOffers");
const { pages } = require("./listingReview");
const { buddyLiveHref } = require("../readOnlyFeed");

const MARKETPLACE_ID = "EBAY_US";
const FEEDBACK_LOOKBACK_DAYS = 8;
const FEEDBACK_PAGES = 3;
const LOOKBACK_DAYS = 120;
const APPEAL_DAYS = 30;
const SELLER_BUSINESS_DAYS = 3;
const DAY_MS = 86400000;
const UNTRACKED_DAYS = 14;
const NO_TRACKING_ID = "999"; // eBay's shipment id when an order was marked shipped with no tracking number
const HOUR_MS = 3600000;
const SCAN_REMINDER_HOURS = [24, 72]; // warn again at 72 hours if it still has no scan
const DEADLINE_STAGE_HOURS = [48, 24, 6]; // warn once each as eBay's due date approaches
const SCAN_WATCH_DAYS = 21; // only look at packages shipped in the last 21 days, open case or not
const DELIVERY_LOOKBACK_DAYS = 75; // GetOrders date range cap is 90 days; stay under it
const OPEN_URLS = {
  return: "https://www.ebay.com/sh/returns",
  case: "https://www.ebay.com/sh/cases",
  cancel: "https://www.ebay.com/sh/ord",
  feedback: "https://www.ebay.com/sh/overview",
};
const KIND_LABELS = {
  return: "Return request",
  case: "Case",
  cancel: "Buyer cancel request",
  feedback: "Negative feedback",
};

/** Plain words for eBay's reason codes, so a warning never quotes raw enums. */
const REASON_PHRASES = {
  NO_LONGER_NEED: "the buyer no longer wants the item",
  CHANGED_MIND: "the buyer changed their mind",
  DEFECTIVE_ITEM: "the buyer says the item is defective",
  NOT_AS_DESCRIBED: "the buyer says it is not as described",
  ARRIVED_DAMAGED: "the buyer says it arrived damaged",
  MISSING_PARTS: "the buyer says parts are missing",
  WRONG_ITEM: "the buyer says the wrong item arrived",
  LATE: "the buyer says it arrived late",
  DUPLICATE: "the buyer says they accidentally ordered two",
  EMPTY_BOX: "the buyer says the box arrived empty",
  NOT_RECEIVED: "the buyer says the item never arrived",
  INR_NOT_RECEIVED: "the buyer says the item never arrived",
  INR_SUSPICIOUS: "the buyer says the item never arrived",
};
const CANCEL_REASON_PHRASES = {
  BUYER_NO_LONGER_WANTS: "the buyer no longer wants the order",
  BUYER_NO_LONGER_WANTS_ITEM: "the buyer no longer wants the order",
  BUYER_NOT_AVAILABLE: "the buyer says they cannot receive the order",
  ORDER_NOT_PAID: "the buyer has not paid for the order",
  BUYER_CANCEL: "the buyer asked to cancel the order",
};

const host = (env = process.env) =>
  env.EBAY_ENVIRONMENT === "sandbox" ? "https://api.sandbox.ebay.com" : "https://api.ebay.com";
const wrap = (value) => (value == null ? [] : Array.isArray(value) ? value : [value]);
const isoOrNull = (value) => {
  // The Post-Order API wraps its dates: { value: "2026-12-11T08:00:00.000Z" }.
  const text = String((value && typeof value === "object" ? value.value : value) ?? "").trim();
  return text && Number.isFinite(Date.parse(text)) ? text : null;
};

const isOpen = (status) => !/CLOSED/i.test(String(status || ""));

/**
 * The last day to fix an "item not received" request. After 3 business days
 * the buyer can hand it to eBay. The date eBay's search returns is weeks
 * later, so it is not used.
 */
function sellerDeadline(createdAt) {
  if (!createdAt) return null;
  const pacific = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date(createdAt));
  let day = Date.parse(`${pacific}T12:00:00Z`);
  for (let left = SELLER_BUSINESS_DAYS; left > 0; ) {
    day += DAY_MS;
    if (![0, 6].includes(new Date(day).getUTCDay())) left -= 1;
  }
  return new Date(day).toISOString().slice(0, 10);
}

/** Buyer names are stripped before anything is stored or fed to a screen. */
function sanitize(issue) {
  const { buyer: _buyer, buyerLoginName: _login, buyerUserId: _id, ...rest } = issue || {};
  return rest;
}

function normalizeReturn(member) {
  if (!member || typeof member !== "object") return null;
  const externalId = String(member.returnId || member.return_request_id || "").trim();
  if (!externalId) return null;
  // dueAt is eBay's own respond-by field; deadline mirrors it for the older screens.
  const dueAt = isoOrNull(
    member.sellerResponseDue?.respondByDate ||
      member.responseDueTime ||
      member.statusInfo?.responseDueTime ||
      member.sellerResponseDueDate,
  );
  return sanitize({
    kind: "return",
    externalId,
    status: String(member.state || member.returnState || member.status || "open"),
    createdAt: isoOrNull(member.creationInfo?.creationDate || member.creationDate || member.lastActivityDate),
    deadline: dueAt,
    dueAt,
    itemId: String(member.creationInfo?.item?.itemId || member.item?.itemId || member.itemId || "") || null,
    title: String(member.item?.title || member.itemTitle || "").trim() || null,
    text: String(member.creationInfo?.reason || member.reason || "").trim() || null,
  });
}

/** An "item not received" request. It becomes a case if nobody fixes it in time. */
function normalizeInquiry(member) {
  const id = String(member?.inquiryId || "").trim();
  if (!id) return null;
  const createdAt = isoOrNull(member.creationDate);
  return {
    kind: "case",
    externalId: `inquiry:${id}`,
    label: "Item-not-received request",
    status: String(member.inquiryStatusEnum || "OPEN"),
    createdAt,
    deadline: sellerDeadline(createdAt),
    // The countdown uses eBay's own respondByDate field, never hand math.
    dueAt: isoOrNull(member.respondByDate),
    itemId: member.itemId ? String(member.itemId) : null,
    title: null,
    text: null,
    action:
      "Refund the buyer, or add a tracking number that shows delivery, in Seller Hub → Cases. A message alone does not stop the clock: after this date the buyer can hand it to eBay, and a loss counts against your seller level.",
  };
}

/** A case eBay decided against the seller that can still be appealed. */
function appealIssue(detail, now = Date.now()) {
  if (!detail?.caseId || detail.sellerOutcome !== "LOSE" || detail.appealDetails?.eligibleForAppeal !== true) return null;
  const closedAt = isoOrNull(detail.lastModifiedDate);
  if (!closedAt) return null;
  const until = Date.parse(closedAt) + APPEAL_DAYS * DAY_MS;
  if (until < now) return null;
  return {
    kind: "case",
    externalId: `appeal:${detail.caseId}`,
    label: "Appealable lost case",
    status: "APPEALABLE",
    createdAt: closedAt,
    deadline: new Date(until).toISOString().slice(0, 10),
    itemId: detail.itemId ? String(detail.itemId) : null,
    title: null,
    text: null,
    action:
      "Appeal it in Seller Hub → Cases only if you have proof, such as a tracking number that shows delivery. Winning removes the case and its defect from your seller level.",
  };
}

function normalizeCase(member) {
  if (!member || typeof member !== "object") return null;
  const externalId = member.caseId != null ? String(member.caseId) : String(member.case_id || "").trim();
  if (!externalId) return null;
  const dueAt = isoOrNull(member.responseDueDate || member.respondByDate || member.responseByDate);
  return sanitize({
    kind: "case",
    externalId,
    status: String(member.caseStatusEnum || member.case_status || "OPEN"),
    createdAt: isoOrNull(member.caseCreationDate || member.creationDate),
    deadline: dueAt,
    dueAt,
    itemId: member.itemId ? String(member.itemId) : null,
    title: String(member.itemTitle || member.item?.title || "").trim() || null,
    text: String(member.reason || "").trim() || null,
  });
}

/**
 * A buyer's request to cancel an order. eBay's own sellerResponseDueDate is
 * the time the seller must answer by; a closed cancellation carries
 * cancelCloseDate and is not open any more.
 */
function normalizeCancel(member) {
  if (!member || typeof member !== "object") return null;
  const externalId = String(member.cancelId || member.cancel_id || "").trim();
  if (!externalId) return null;
  const dueAt = isoOrNull(member.sellerResponseDueDate);
  return sanitize({
    kind: "cancel",
    externalId,
    label: "Buyer cancel request",
    status: String(member.cancelStatus || member.cancelState || "CANCEL_REQUESTED"),
    createdAt: isoOrNull(member.cancelRequestDate),
    deadline: dueAt,
    dueAt,
    itemId: member.itemId ? String(member.itemId) : null,
    title: String(member.itemTitle || member.item?.title || "").trim() || null,
    text: String(member.cancelReason || "").trim() || null,
    openUrl: OPEN_URLS.cancel,
    action:
      "Approve or reject the cancellation in Seller Hub → Orders before the time eBay gave. Approving cancels the order and refunds the buyer automatically; rejecting is only safe if the order already shipped with tracking that shows it left.",
  });
}

/** Still waiting on the seller: no close date and an active status. */
function isOpenCancel(member) {
  if (!member || typeof member !== "object" || member.cancelCloseDate) return false;
  return /REQUESTED|PENDING|AWAITING|OPEN|IN_PROGRESS/i.test(String(member.cancelStatus || member.cancelState || ""));
}

function parseReturns(body) {
  return wrap(body?.members).map(normalizeReturn).filter(Boolean);
}

function parseCases(body) {
  return wrap(body?.members).map(normalizeCase).filter(Boolean);
}

function parseCancellations(body) {
  return wrap(body?.cancellations || body?.members).map(normalizeCancel).filter(Boolean);
}

/** Negative feedback left for the seller, from the Trading API. */
function parseFeedbackXml(xml) {
  const response = parseTradingResponse(String(xml || ""), "GetFeedbackResponse");
  return wrap(response.FeedbackArray?.Feedback)
    .map((entry) => {
      if (!entry || typeof entry !== "object") return null;
      if (
        String(entry.CommentType || "")
          .trim()
          .toLowerCase() !== "negative"
      )
        return null;
      const createdAt = isoOrNull(entry.TimeOfComment);
      const externalId =
        String(entry.TransactionID || "").trim() ||
        (entry.ItemID && createdAt ? `${entry.ItemID}:${createdAt}` : "");
      if (!externalId) return null;
      return sanitize({
        kind: "feedback",
        externalId,
        status: "Negative feedback",
        createdAt,
        deadline: null,
        itemId: entry.ItemID ? String(entry.ItemID) : null,
        title: String(entry.ItemTitle || entry.Item?.Title || "").trim() || null,
        text: String(entry.CommentText || "").trim() || null,
      });
    })
    .filter(Boolean);
}

/** What to do, in plain words, with the deadline eBay gave (if any). */
function whatToDo(issue) {
  if (issue.action) return `${issue.deadline ? `Last day: ${issue.deadline}. ` : ""}${issue.action}`;
  const due = issue.deadline
    ? ` eBay's response window ends ${issue.deadline}.`
    : " eBay did not return a due date; the page below shows the exact deadline.";
  if (issue.kind === "return") {
    return `Respond in Seller Hub → Returns: accept the return and refund when the item arrives, message the buyer, or offer a discount to keep the sale.${due}`;
  }
  if (issue.kind === "case") {
    return `Answer the case in Seller Hub → Cases: refund, replace, or add tracking. Reply before the deadline or eBay can decide for you.${due}`;
  }
  return "Read it, then reply publicly and stay factual. Ask the buyer for a revision — buyers can revise feedback within 30 days. Never retaliate; that risks eBay action.";
}

/* ------------------------------------------------------- time-critical warnings */

/** What each warning stage is called, in plain words. */
function stagePhrase(stage) {
  return (
    {
      open: "just opened",
      nodate: "deadline unknown",
      h48: "48 hours left",
      h24: "24 hours left",
      h6: "6 hours left",
      "24": "1 day without a scan",
      "72": "3 days without a scan",
      uncheckable: "scans cannot be checked",
    }[String(stage)] || String(stage)
  );
}

/** What the buyer says, from eBay's reason codes or the buyer's own words. */
function buyerSays(issue) {
  if (issue?.kind === "cancel") {
    const phrase = CANCEL_REASON_PHRASES[issue.text];
    if (phrase) return phrase;
    if (issue.text) return `the buyer's reason: ${String(issue.text).replace(/_/g, " ").toLowerCase()}`;
    return "the buyer asked eBay to cancel the order";
  }
  if (issue?.label === "Item-not-received request") return "the buyer says the item never arrived";
  const text = String(issue?.text || "").trim();
  if (!text) return "the buyer opened this request";
  if (REASON_PHRASES[text]) return REASON_PHRASES[text];
  if (/^[A-Z0-9_]+$/.test(text)) return `the buyer's reason: ${text.replace(/_/g, " ").toLowerCase()}`;
  return `the buyer wrote “${text.slice(0, 160)}”`; // the buyer's own words, quoted
}

/** "how long is left", always counted from eBay's own date — never hand-worked. */
function timeLeftText(dueAt, now = Date.now()) {
  const due = isoOrNull(dueAt);
  if (!due)
    return "eBay did not return the exact time it needs an answer, so how long is left cannot be checked";
  const ms = Date.parse(due) - now;
  if (ms <= 0) return `the time eBay gave has already passed (${due}) — treat it as overdue right now`;
  const hours = Math.floor(ms / HOUR_MS);
  return `eBay needs your answer by ${due} — ${hours} hour${hours === 1 ? "" : "s"} left`;
}

/**
 * The scan state of an outbound package. eBay's order and fulfillment data the
 * app already reads carries no carrier scans, and there is no free official
 * scan source usable without registered carrier credentials (USPS, UPS and
 * FedEx all require accounts), so the honest default is "unknown" — never a
 * guess that the package moved. A future configured source can pass its own
 * `scanState` function instead.
 */
function scanStateFromRow(row) {
  const raw = String(row?.scan_state || row?.tracking_status || row?.raw_data?.trackingStatus || "").trim();
  if (!raw) return "unknown";
  const upper = raw.toUpperCase();
  if (upper.includes("DELIVER")) return "delivered";
  if (upper.includes("NO_SCAN") || upper === "NONE") return "no_scan";
  if (upper.includes("SCAN") || /IN_TRANSIT|ACCEPTED|OUT_FOR_DELIVERY|IN_TRANSIT/.test(upper)) return "scanned";
  return "unknown";
}

/**
 * eBay's own delivered time for an order (GetOrders), or null when eBay gives
 * none. Checked at ShippingDetails.ShippingServiceOptions.ShippingPackageInfo,
 * ShippingServiceSelected.ShippingPackageInfo and each transaction's
 * ShippingServiceSelected.ShippingPackageInfo — ActualDeliveryTime is only
 * returned after the order has been delivered to the buyer.
 */
function actualDeliveryTimeOf(order) {
  // Trading API XML keeps eBay's PascalCase field names.
  const direct =
    isoOrNull(order?.ShippingDetails?.ShippingServiceOptions?.ShippingPackageInfo?.ActualDeliveryTime) ||
    isoOrNull(order?.ShippingServiceSelected?.ShippingPackageInfo?.ActualDeliveryTime);
  if (direct) return direct;
  for (const entry of wrap(order?.TransactionArray?.Transaction)) {
    const value = isoOrNull(entry?.ShippingServiceSelected?.ShippingPackageInfo?.ActualDeliveryTime);
    if (value) return value;
  }
  return null;
}

/**
 * Read eBay's own delivery times: Trading API GetOrders (DetailLevel ReturnAll)
 * over the last `lookbackDays`, returning `{ [orderID]: ISO actualDeliveryTime }`
 * for orders eBay says were delivered. Field and docs:
 * Order.ShippingDetails.ShippingServiceOptions.ShippingPackageInfo.ActualDeliveryTime —
 * https://developer.ebay.com/devzone/xml/docs/reference/ebay/types/ShippingPackageInfoType.html
 * (call reference https://developer.ebay.com/devzone/xml/docs/reference/ebay/getorders.html).
 * Throws on any failure so callers can record it; never guesses a delivery.
 */
async function fetchDeliveryTimes({
  token,
  request = fetch,
  env = process.env,
  now = Date.now(),
  lookbackDays = DELIVERY_LOOKBACK_DAYS,
  pages = 10,
} = {}) {
  if (!token) throw Error("eBay is not connected.");
  const from = new Date(now - lookbackDays * DAY_MS).toISOString();
  const to = new Date(now).toISOString();
  const out = {};
  for (let page = 1; page <= Math.max(1, pages); page += 1) {
    const body =
      `<?xml version="1.0" encoding="utf-8"?>` +
      `<GetOrdersRequest xmlns="urn:ebay:apis:eBLBaseComponents">` +
      `<DetailLevel>ReturnAll</DetailLevel>` +
      `<OrderRole>Seller</OrderRole>` +
      `<CreateTimeFrom>${from}</CreateTimeFrom>` +
      `<CreateTimeTo>${to}</CreateTimeTo>` +
      `<Pagination><EntriesPerPage>100</EntriesPerPage><PageNumber>${page}</PageNumber></Pagination>` +
      `</GetOrdersRequest>`;
    const response = await request(`${host(env)}/ws/api.dll`, {
      method: "POST",
      headers: tradingHeaders("GetOrders", token),
      body,
      signal: AbortSignal.timeout(25000),
    });
    if (!response.ok) throw Error(`GetOrders HTTP ${response.status ?? response.statusText ?? "error"}`);
    const root = parseTradingResponse(await response.text(), "GetOrdersResponse");
    const entries = wrap(root?.OrderArray?.Order);
    for (const order of entries) {
      const deliveredAt = actualDeliveryTimeOf(order);
      if (deliveredAt && order?.OrderID != null) out[String(order.OrderID)] = deliveredAt;
    }
    const totalPages = Number(root?.PaginationResult?.TotalNumberOfPages) || 1;
    if (page >= totalPages || entries.length === 0) break;
  }
  return out;
}

/** True when one of this order's line items is on an open inquiry, return or case. */
function hasOpenCaseFor(order, issues) {
  const ids = new Set((order?.order_items || []).map((item) => String(item.marketplace_item_id || "")));
  if (!ids.size) return false;
  return (issues || [])
    .filter(isDeadlineIssue)
    .some((issue) => issue.itemId && ids.has(String(issue.itemId)));
}

/**
 * Decide whether this shipped order still deserves a scan check right now.
 * Returns null when it must stay quiet: eBay already says delivered, a source
 * already says scanned, it is older than 21 days without an open case, or it
 * has not been 24 hours yet. Otherwise returns the state — "no_scan" is a real
 * answer from a source; "unknown" means nothing can be checked and must never
 * be phrased as "no scan".
 */
function scanWatchPlan(order, issues, now, scanState) {
  if (!order?.tracking_number || !isoOrNull(order.shipped_at)) return null;
  if (isoOrNull(order.deliveredAt)) return null; // eBay's ActualDeliveryTime says delivered — done
  const shippedAt = Date.parse(order.shipped_at);
  const withinWindow = now - shippedAt <= SCAN_WATCH_DAYS * DAY_MS;
  if (!withinWindow && !hasOpenCaseFor(order, issues)) return null; // only the last 21 days, open case or not
  const ageHours = (now - shippedAt) / HOUR_MS;
  if (ageHours < SCAN_REMINDER_HOURS[0]) return null; // not even 24 hours yet
  const state = (scanState || scanStateFromRow)(order);
  if (state === "delivered" || state === "scanned") return null; // a real answer says it moved
  return { state, ageHours };
}

/** One quiet line for the packages whose scans cannot be checked — never a per-order alarm. */
function uncheckableScanWarning(orders) {
  const trackings = orders.map((order) => String(order.tracking_number || "").trim()).filter(Boolean);
  const shown = trackings.slice(0, 12);
  const more = trackings.length - shown.length;
  return {
    key: "scan:uncheckable",
    kind: "scan",
    stage: "uncheckable",
    label: "Scans cannot be checked",
    itemId: null,
    title: null,
    deadline: null,
    buyerSays: null,
    proofOfDelivery: "cannot check",
    quiet: true,
    text:
      `Cannot check scans for ${orders.length} recent package${orders.length === 1 ? "" : "s"}: ` +
      `${shown.join(", ")}${more > 0 ? ` and ${more} more` : ""} — ` +
      `no source here can read outbound carrier scans, so nothing is assumed about whether they moved. ` +
      `eBay's own delivered time is checked first; open the carrier's tracking page by hand if a deadline is near.`,
    url: OPEN_URLS.cancel,
  };
}

/** Open inquiries, returns, cases and buyer cancel requests — the ones with a deadline. */
function isDeadlineIssue(issue) {
  if (!issue || !["case", "return", "cancel"].includes(String(issue.kind))) return false;
  if (["APPEALABLE", "NO_TRACKING"].includes(String(issue.status))) return false;
  return isOpen(issue.status);
}

/** eBay's own due date for an issue, if it returned one. */
function dueAtOf(issue) {
  return isoOrNull(issue?.dueAt) || isoOrNull(issue?.deadline) || null;
}

/** Whether there is proof of delivery for the item behind an issue: "yes", "no" or "cannot check". */
function proofFor(issue, orders = [], scanState) {
  if (!issue?.itemId) return "cannot check";
  const row = orders.find((order) =>
    (order?.order_items || []).some((item) => String(item.marketplace_item_id) === String(issue.itemId)),
  );
  if (!row) return "cannot check";
  // eBay's own ActualDeliveryTime is proof of delivery, whatever the carrier scan says.
  if (isoOrNull(row.deliveredAt)) return "yes";
  if (!row.tracking_number) return "no";
  const state = (scanState || scanStateFromRow)(row);
  if (state === "delivered") return "yes";
  if (state === "unknown") return "cannot check";
  return "no";
}

/** The one best thing to do, in plain words, shaped by the proof of delivery. */
function bestAction(proof, dueAt) {
  if (proof === "yes")
    return "add the tracking that shows delivery to this request in Seller Hub — proof of delivery is the strongest answer";
  return `offering a refund is not enough — the refund has to be sent before the deadline. Send the refund (or add tracking that shows delivery) in Seller Hub before ${
    isoOrNull(dueAt) || "the deadline shown on the eBay page"
  }`;
}

/** One deadline warning: which item, what the buyer says, time left, proof of delivery, one action. */
function deadlineWarning(issue, { stage, now = Date.now(), orders = [], scanState } = {}) {
  const dueAt = dueAtOf(issue);
  const label = issue.label || KIND_LABELS[issue.kind] || "eBay request";
  const item =
    issue.title || (issue.itemId ? `eBay item ${issue.itemId}` : `${label} #${String(issue.externalId || "").slice(0, 24)}`);
  const proof = proofFor(issue, orders, scanState);
  return {
    key: `deadline:${issue.kind}:${issue.externalId}:${stage}`,
    kind: "deadline",
    issueKind: issue.kind,
    stage,
    label: `${label} — ${stagePhrase(stage)}`,
    itemId: issue.itemId || null,
    title: issue.title || null,
    deadline: dueAt,
    buyerSays: buyerSays(issue),
    proofOfDelivery: proof,
    text: `${item}: ${buyerSays(issue)}. ${timeLeftText(dueAt, now)}. Proof of delivery: ${proof}. Best thing to do: ${bestAction(
      proof,
      dueAt,
    )}.`,
    url: issue.openUrl || OPEN_URLS[issue.kind] || OPEN_URLS.case,
  };
}

/** One no-scan warning for a shipped order, at the 24 or 72 hour mark. Ages are in days, never raw hours. */
function scanWarning(order, { stage, now = Date.now(), state } = {}) {
  const shippedAt = isoOrNull(order.shipped_at);
  const age = shippedAt ? Math.max(1, Math.round((now - Date.parse(shippedAt)) / DAY_MS)) : null;
  const items = order.order_items || [];
  const item = items[0]?.title || `eBay order ${order.marketplace_order_id}`;
  const itemId = items.find((line) => line.marketplace_item_id)?.marketplace_item_id || null;
  const tracking = order.tracking_number;
  const proof = state === "no_scan" ? "no" : "cannot check";
  // Only eBay pages are linked; the carrier check is named in words.
  const checked = order.carrier
    ? `the ${String(order.carrier).toUpperCase()} tracking page for ${tracking}`
    : `the carrier's tracking page for ${tracking}`;
  const since = age == null ? `at ${shippedAt || "an unknown time"}` : `${age} day${age === 1 ? "" : "s"} ago (${shippedAt})`;
  const text =
    state === "no_scan"
      ? `${item} was marked shipped ${since} and tracking ${tracking} still has no carrier scan — nothing has touched the package yet. Proof of delivery: no. Best thing to do: check ${checked} now; if there is still no scan, treat the package as lost today (contact the carrier, resend or refund) before the buyer opens a case.`
      : `${item} was marked shipped ${since} with tracking ${tracking}. Proof of delivery: cannot check — eBay does not return carrier scans for outbound packages and there is no free official scan source, so do not assume the package has moved. Best thing to do: open ${checked} now; if the carrier shows no scan, treat the package as lost today and act before the buyer opens a case.`;
  return {
    key: `scan:${stage}:${order.id || order.marketplace_order_id}`,
    kind: "scan",
    stage: String(stage),
    label: `No carrier scan — ${stagePhrase(stage)}`,
    itemId,
    title: items[0]?.title || null,
    deadline: null,
    buyerSays: null,
    proofOfDelivery: proof,
    text,
    url: OPEN_URLS.cancel,
  };
}

/** The warning eBay's own failed read produces: says so, and never claims everything is fine. */
function readFailedWarning() {
  return {
    key: "read:ebay",
    kind: "read",
    stage: "open",
    label: "eBay could not be read",
    itemId: null,
    title: null,
    deadline: null,
    buyerSays: null,
    proofOfDelivery: "cannot check",
    text: "eBay could not be read right now, so the deadline and no-scan warnings cannot be checked. Open Seller Hub yourself and answer anything close to its deadline — do not assume nothing is due.",
    url: OPEN_URLS.case,
  };
}

/** The warnings that are true right now: one per issue or order, at its most urgent stage. */
function activeWarnings({ issues = [], orders = [], now = Date.now(), scanState } = {}) {
  const warnings = [];
  const notes = [];
  for (const issue of issues) {
    if (!isDeadlineIssue(issue)) continue;
    const dueAt = dueAtOf(issue);
    if (!dueAt) {
      warnings.push(deadlineWarning(issue, { stage: "nodate", now, orders, scanState }));
      continue;
    }
    const hoursLeft = (Date.parse(dueAt) - now) / HOUR_MS;
    const stage = hoursLeft <= 6 ? "h6" : hoursLeft <= 24 ? "h24" : hoursLeft <= 48 ? "h48" : null;
    if (stage) warnings.push(deadlineWarning(issue, { stage, now, orders, scanState }));
  }
  let noShipTime = 0;
  const uncheckable = [];
  for (const order of orders) {
    if (!order?.tracking_number) continue; // shipped with no tracking number: the existing untracked warning covers it
    if (!isoOrNull(order.shipped_at)) {
      noShipTime += 1;
      continue;
    }
    const plan = scanWatchPlan(order, issues, now, scanState);
    if (!plan) continue;
    if (plan.state === "no_scan") {
      // A real source says there is no scan — the only case that warns.
      const stage = plan.ageHours >= SCAN_REMINDER_HOURS[1] ? String(SCAN_REMINDER_HOURS[1]) : String(SCAN_REMINDER_HOURS[0]);
      warnings.push(scanWarning(order, { stage, now, state: plan.state }));
    } else {
      uncheckable.push(order); // cannot check: one quiet line below, never a per-order alarm
    }
  }
  if (uncheckable.length) warnings.push(uncheckableScanWarning(uncheckable));
  if (noShipTime)
    notes.push(`${noShipTime} shipped order(s) have no ship time on record — the no-scan check cannot run for them`);
  return { warnings, notes };
}

/**
 * Every warning that is due to be alerted right now: the "just opened" notice
 * for each open deadline issue plus each crossed 48/24/6 hour stage, and each
 * crossed 24/72 hour no-scan stage for orders a real source says have no scan.
 * Uncheckable scans never email — the quiet line in activeWarnings is display
 * only. The alert layer sends each key once.
 */
function alertCandidates({ issues = [], orders = [], now = Date.now(), scanState } = {}) {
  const out = [];
  for (const issue of issues) {
    if (!isDeadlineIssue(issue)) continue;
    out.push(deadlineWarning(issue, { stage: "open", now, orders, scanState }));
    const dueAt = dueAtOf(issue);
    if (!dueAt) continue;
    const hoursLeft = (Date.parse(dueAt) - now) / HOUR_MS;
    for (const hours of DEADLINE_STAGE_HOURS)
      if (hoursLeft <= hours) out.push(deadlineWarning(issue, { stage: `h${hours}`, now, orders, scanState }));
  }
  for (const order of orders) {
    const plan = scanWatchPlan(order, issues, now, scanState);
    if (!plan || plan.state !== "no_scan") continue; // only a real "no scan" answer emails; uncheckable stays quiet
    for (const hours of SCAN_REMINDER_HOURS)
      if (plan.ageHours >= hours) out.push(scanWarning(order, { stage: String(hours), now, state: plan.state }));
  }
  return out;
}

/** The shipped eBay orders the app already tracks, newest ship time first. */
async function readShippedOrders(db, tenantId) {
  const { data, error } = await db
    .from("orders")
    .select("id,marketplace_order_id,order_status,tracking_number,carrier,shipped_at,order_items(id,title,marketplace_item_id)")
    .eq("tenant_id", tenantId)
    .eq("marketplace", "ebay")
    .eq("order_status", "shipped")
    .order("shipped_at", { ascending: false })
    .range(0, 499);
  if (error) throw Error(`order rows: ${String(error.message || error.code || "read failed").slice(0, 80)}`);
  return Array.isArray(data) ? data : [];
}

/**
 * Warnings for a set of issues: reads the shipped orders when a database is
 * available, builds the active warnings, and — when an eBay source failed —
 * leads with the honest "eBay could not be read" warning so a failure is never
 * mistaken for an all-clear.
 */
async function warningsReport({
  issues = [],
  notes = [],
  db = null,
  tenantId = null,
  orders: providedOrders = null,
  deliveryTimes = null,
  now = Date.now(),
  scanState,
} = {}) {
  let orders = [];
  const reportNotes = [...notes];
  if (Array.isArray(providedOrders)) orders = providedOrders;
  else if (db && tenantId) {
    try {
      orders = await readShippedOrders(db, tenantId);
    } catch (error) {
      reportNotes.push(`orders: ${String(error?.message || error).slice(0, 80)}`);
    }
  } else reportNotes.push("orders: order rows are not available here — the no-scan check cannot run");
  // eBay's own delivered times (GetOrders ActualDeliveryTime) count as proof of delivery.
  if (deliveryTimes && typeof deliveryTimes === "object") {
    orders = orders.map((order) => ({
      ...order,
      deliveredAt: deliveryTimes[String(order.marketplace_order_id)] || order.deliveredAt || null,
    }));
  }
  const active = activeWarnings({ issues, orders, now, scanState });
  const readFailed = notes.some((note) => /^(returns|not-received requests|cases|cancellations):/.test(note));
  const warnings = readFailed ? [readFailedWarning(), ...active.warnings] : active.warnings;
  return {
    warnings,
    alerts: readFailed ? [readFailedWarning(), ...alertCandidates({ issues, orders, now, scanState })] : alertCandidates({ issues, orders, now, scanState }),
    notes: [...reportNotes, ...active.notes],
  };
}

/** Deadline and no-scan warnings read live from eBay plus the stored orders. */
async function readWarnings(options = {}) {
  const notes = [];
  const read = async (label, fn) => {
    try {
      return await fn();
    } catch (error) {
      notes.push(
        `${label}: ${String(error?.message || error)
          .replace(/^eBay /, "")
          .slice(0, 80)}`,
      );
      return [];
    }
  };
  const [returns, inquiries, openCases, cancellations] = await Promise.all([
    read("returns", () => fetchReturns(options)),
    read("not-received requests", () => fetchInquiries(options)),
    read("cases", () => fetchCases(options)),
    read("cancellations", () => fetchCancellations(options)),
  ]);
  const issues = [...returns, ...inquiries, ...openCases, ...cancellations];
  // eBay's own delivered times are read too; a failure is named, never hidden.
  const deliveryTimes = await readDeliveryTimes(options, notes);
  const report = await warningsReport({ ...options, issues, notes, deliveryTimes });
  return { ...report, issues };
}

/**
 * eBay's delivered times for a report. Pass a `notes` array to name a failed
 * read (the checker and morning paths); without one the failure stays silent
 * (the display paths) — but it is never turned into an all-clear either way.
 */
async function readDeliveryTimes(options = {}, notes = null) {
  if (!options?.token) return null;
  try {
    return await fetchDeliveryTimes(options);
  } catch (error) {
    if (notes)
      notes.push(
        `deliveries: ${String(error?.message || error)
          .replace(/^eBay /, "")
          .slice(0, 80)}`,
      );
    return null;
  }
}

async function postOrderGet(path, { token, refreshToken, request = fetch, env = process.env }) {
  if (!token) throw Error("eBay is not connected.");
  const send = (accessToken) => request(`${host(env)}${path}`, {
    headers: {
      // eBay's Post-Order API takes the same user token, but only after the word IAF; Bearer answers 401.
      Authorization: `IAF ${accessToken}`,
      Accept: "application/json",
      "X-EBAY-API-MARKETPLACE-ID": MARKETPLACE_ID,
    },
    signal: AbortSignal.timeout(25000),
  });
  let res = await send(token);
  if (res.status === 401 && typeof refreshToken === "function") {
    const refreshed = await refreshToken();
    if (refreshed) res = await send(refreshed);
  }
  if (!res.ok) {
    const details = await res.clone?.().json?.().catch?.(() => null);
    const apiError = details?.errors?.[0];
    throw Error(`HTTP ${res.status}${apiError ? ` (${apiError.errorId || apiError.category || "eBay"}: ${String(apiError.message || "unauthorized").slice(0, 120)})` : ""}`);
  }
  return res.json();
}

/** "&<prefix>creation_date_range_from=..&.._to=..": without it eBay only looks back a short while. */
function dateRange(prefix, now = Date.now()) {
  const iso = (ms) => new Date(ms).toISOString();
  return `limit=50&${prefix}creation_date_range_from=${iso(now - LOOKBACK_DAYS * DAY_MS)}&${prefix}creation_date_range_to=${iso(now)}`;
}

// eBay's own "open" filters also hand back closed rows, so the status is checked here.
async function fetchReturns(options) {
  const body = await postOrderGet(`/post-order/v2/return/search?${dateRange("", options.now)}`, options);
  return parseReturns(body).filter((issue) => isOpen(issue.status));
}

async function fetchInquiries(options) {
  const body = await postOrderGet(`/post-order/v2/inquiry/search?${dateRange("inquiry_", options.now)}`, options);
  return wrap(body?.members)
    .map(normalizeInquiry)
    .filter((issue) => issue && isOpen(issue.status));
}

/** Open buyer cancel requests; eBay's sellerResponseDueDate is when the seller must answer. */
async function fetchCancellations(options) {
  const body = await postOrderGet(`/post-order/v2/cancellation/search?${dateRange("", options.now)}`, options);
  return wrap(body?.cancellations || body?.members)
    .filter(isOpenCancel)
    .map(normalizeCancel)
    .filter(Boolean);
}

/** Open cases, plus the ones just lost that can still be appealed. */
async function fetchCases(options) {
  const now = options.now || Date.now();
  const body = await postOrderGet(`/post-order/v2/casemanagement/search?${dateRange("case_", now)}`, options);
  const open = parseCases(body).filter((issue) => isOpen(issue.status));
  const recent = wrap(body?.members).filter(
    (member) =>
      !isOpen(member.caseStatusEnum || "OPEN") &&
      Date.parse(isoOrNull(member.lastModifiedDate)) > now - APPEAL_DAYS * DAY_MS,
  );
  const details = await Promise.all(
    recent.map((member) => postOrderGet(`/post-order/v2/casemanagement/${encodeURIComponent(member.caseId)}`, options)),
  );
  return [...open, ...details.map((detail) => appealIssue(detail, now)).filter(Boolean)];
}

/** A recent order marked shipped with no tracking number: the usual way to lose a "not received" case. */
function untrackedIssue(order) {
  const shipments = wrap(order?.fulfillmentHrefs);
  if (!order?.orderId || order.orderFulfillmentStatus !== "FULFILLED" || !shipments.length) return null;
  if (shipments.some((href) => String(href).split("/").pop() !== NO_TRACKING_ID)) return null;
  const item = wrap(order.lineItems)[0] || {};
  return {
    kind: "case",
    externalId: `untracked:${order.orderId}`,
    label: "Untracked order",
    openUrl: "https://www.ebay.com/sh/ord",
    status: "NO_TRACKING",
    createdAt: isoOrNull(order.creationDate),
    deadline: null,
    itemId: item.legacyItemId ? String(item.legacyItemId) : null,
    title: String(item.title || "").trim() || null,
    text: null,
    action:
      "Add the tracking number to this order in Seller Hub → Orders. Without one, eBay sides with the buyer if they say it never came.",
  };
}

async function fetchUntracked({ token, request = fetch, env = process.env, now = Date.now() } = {}) {
  if (!token) throw Error("eBay is not connected.");
  const from = new Date(now - UNTRACKED_DAYS * DAY_MS).toISOString();
  const filter = encodeURIComponent(`creationdate:[${from}..]`);
  const res = await request(`${host(env)}/sell/fulfillment/v1/order?limit=200&filter=${filter}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    signal: AbortSignal.timeout(25000),
  });
  if (!res.ok) throw Error(`HTTP ${res.status}`);
  return wrap((await res.json()).orders).map(untrackedIssue).filter(Boolean);
}

/** Recent feedback left for the seller; Negative only. */
async function fetchNegativeFeedback({ token, request = fetch, env = process.env, now = Date.now() } = {}) {
  if (!token) throw Error("eBay is not connected.");
  const cutoff = now - FEEDBACK_LOOKBACK_DAYS * 86400000;
  const found = [];
  const seen = new Set();
  for (let page = 1; page <= FEEDBACK_PAGES; page += 1) {
    const xml =
      `<?xml version="1.0" encoding="utf-8"?><GetFeedbackRequest xmlns="urn:ebay:apis:eBLBaseComponents">` +
      `<FeedbackType>FeedbackReceivedAsSeller</FeedbackType>` +
      `<Pagination><EntriesPerPage>200</EntriesPerPage><PageNumber>${page}</PageNumber></Pagination></GetFeedbackRequest>`;
    const res = await request(`${host(env)}/ws/api.dll`, {
      method: "POST",
      headers: tradingHeaders("GetFeedback", token),
      body: xml,
      signal: AbortSignal.timeout(25000),
    });
    if (!res.ok) throw Error(`HTTP ${res.status}`);
    const rows = parseFeedbackXml(await res.text());
    for (const row of rows) {
      if (row.createdAt && Date.parse(row.createdAt) < cutoff) continue;
      const key = `${row.itemId || ""}|${row.externalId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      found.push(row);
    }
    if (rows.length < 200) break;
  }
  return found;
}

async function result(query) {
  const { data, error } = await query;
  if (error) throw Error("Post-order issue storage unavailable");
  return data;
}

/** Everything open right now, straight from eBay. A source that fails is named in notes and never hides the others. */
async function readIssues(options = {}) {
  const notes = [];
  const read = async (label, fn) => {
    try {
      return await fn();
    } catch (error) {
      notes.push(
        `${label}: ${String(error?.message || error)
          .replace(/^eBay /, "")
          .slice(0, 80)}`,
      );
      return [];
    }
  };
  const [returns, inquiries, openCases, untracked, feedback, cancellations] = await Promise.all([
    read("returns", () => fetchReturns(options)),
    read("not-received requests", () => fetchInquiries(options)),
    read("cases", () => fetchCases(options)),
    read("untracked orders", () => fetchUntracked(options)),
    read("feedback", () => fetchNegativeFeedback(options)),
    read("cancellations", () => fetchCancellations(options)),
  ]);
  return {
    issues: [...returns, ...inquiries, ...openCases, ...untracked, ...feedback, ...cancellations],
    notes,
  };
}

/** The live list for an outside reader: what it is, the last day, what to do. No buyer details or buyer words. */
function issuesReport({ issues, notes, warnings = [] }) {
  return {
    ok: true,
    complete: notes.length === 0,
    notes,
    issues: issues.map((issue) => ({
      id: `${issue.kind}:${issue.externalId}`,
      label: issue.label || KIND_LABELS[issue.kind],
      title: issue.title || (issue.itemId ? `eBay item ${issue.itemId}` : ""),
      deadline: issue.deadline,
      action: whatToDo(issue),
      url: issue.openUrl || OPEN_URLS[issue.kind],
    })),
    // Time-critical warnings in plain words: item, buyer's words, time left,
    // proof of delivery and the one best thing to do.
    warnings: warnings.map((warning) => ({
      id: warning.key,
      label: warning.label,
      stage: warning.stage,
      text: warning.text,
      deadline: warning.deadline || null,
      url: warning.url,
    })),
  };
}

/**
 * One watch run. New issues are stored once (first_seen = run date) and become
 * approvals; known issues are counted but never re-flagged. The time-critical
 * warnings (no scan at 24/72 hours, deadlines at 48/24/6 hours) ride along so
 * the Morning Run can show them in its list.
 */
async function review(db, owner, date, options = {}) {
  const { issues, notes } = await readIssues(options);
  const warn = await warningsReport({
    issues,
    notes,
    db,
    tenantId: owner,
    deliveryTimes: await readDeliveryTimes(options),
    now: options.now || Date.now(),
    scanState: options.scanState,
  });
  const counts = issues.reduce((all, issue) => {
    const label = issue.label || KIND_LABELS[issue.kind];
    return { ...all, [label]: (all[label] || 0) + 1 };
  }, {});
  const seenRows = await result(
    db.from("postorder_issues").select("kind,external_id").eq("tenant_id", owner),
  );
  const seen = new Set((seenRows || []).map((row) => `${row.kind}:${row.external_id}`));
  const fresh = issues.filter((issue) => !seen.has(`${issue.kind}:${issue.externalId}`));
  if (fresh.length) {
    await result(
      db.from("postorder_issues").upsert(
        fresh.map((issue) => ({
          tenant_id: owner,
          kind: issue.kind,
          external_id: issue.externalId,
          first_seen: date,
          payload: issue,
        })),
        { onConflict: "tenant_id,kind,external_id", ignoreDuplicates: true },
      ),
    );
  }
  const approvals = fresh.map((issue) => ({
    type: "postorder",
    title: `${issue.label || KIND_LABELS[issue.kind]} — act today`,
    summary: `${issue.title || (issue.itemId ? `eBay item ${issue.itemId}` : `#${issue.externalId}`)}${issue.text ? ` — “${issue.text.slice(0, 120)}”` : ""}. ${whatToDo(issue)}`,
    deadline: issue.deadline,
    openUrl: issue.openUrl || OPEN_URLS[issue.kind],
  }));
  const parts = Object.entries(counts)
    .map(([label, count]) => `${count} ${label.toLowerCase()}${count === 1 ? "" : "s"}`);
  return {
    detail:
      `${parts.length ? parts.join(", ") : "No open returns, cases or negative feedback"}; ${fresh.length} new today` +
      (warn.warnings.length
        ? `; ${warn.warnings.length} active warning${warn.warnings.length === 1 ? "" : "s"} (shown in the morning list)`
        : "") +
      `. Nothing was answered or refunded.` +
      (warn.notes.length ? ` Unavailable: ${warn.notes.join("; ")}.` : ""),
    approvals,
    warnings: warn.warnings,
  };
}

/** Every stored issue, newest first, buyer names already stripped, plus the warnings that are true right now. */
async function snapshot(db, owner, options = {}) {
  const rows = await result(
    db
      .from("postorder_issues")
      .select("kind,external_id,first_seen,payload")
      .eq("tenant_id", owner)
      .order("first_seen", { ascending: false })
      .order("external_id"),
  );
  const stored = (rows || []).map((row) => ({
    kind: row.kind,
    externalId: row.external_id,
    ...sanitize(row.payload || {}),
  }));
  const warn = await warningsReport({
    issues: stored,
    db,
    tenantId: owner,
    deliveryTimes: await readDeliveryTimes(options),
    now: options.now || Date.now(),
    scanState: options.scanState,
  });
  return {
    href: buddyLiveHref(),
    items: (rows || []).map((row) => ({
      id: `${row.kind}:${row.external_id}`,
      kind: row.kind,
      label: KIND_LABELS[row.kind],
      firstSeen: row.first_seen,
      ...sanitize(row.payload || {}),
      action: whatToDo(row.payload || {}),
      openUrl: row.payload?.openUrl || OPEN_URLS[row.kind],
    })),
    warnings: warn.warnings,
  };
}

module.exports = {
  DEADLINE_STAGE_HOURS,
  FEEDBACK_LOOKBACK_DAYS,
  KIND_LABELS,
  MARKETPLACE_ID,
  OPEN_URLS,
  SCAN_REMINDER_HOURS,
  SCAN_WATCH_DAYS,
  activeWarnings,
  alertCandidates,
  actualDeliveryTimeOf,
  appealIssue,
  buyerSays,
  deadlineWarning,
  dueAtOf,
  fetchCases,
  fetchCancellations,
  fetchDeliveryTimes,
  fetchInquiries,
  fetchNegativeFeedback,
  fetchReturns,
  fetchUntracked,
  isDeadlineIssue,
  isOpenCancel,
  issuesReport,
  normalizeCancel,
  normalizeCase,
  normalizeInquiry,
  normalizeReturn,
  parseCancellations,
  parseCases,
  parseFeedbackXml,
  parseReturns,
  proofFor,
  readDeliveryTimes,
  readIssues,
  readShippedOrders,
  readWarnings,
  review,
  sanitize,
  scanStateFromRow,
  scanWarning,
  sellerDeadline,
  snapshot,
  stagePhrase,
  timeLeftText,
  untrackedIssue,
  uncheckableScanWarning,
  warningsReport,
  whatToDo,
};
