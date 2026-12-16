"use strict";
// lib/buddy/postOrderWatch.js
// Returns, cases, "item not received" requests and negative feedback, flagged
// the day they appear. Reads the Post-Order return, inquiry and case searches
// and the Trading API's feedback for the seller. A case eBay just decided
// against the seller is flagged too while it can still be appealed. Each issue carries what to do and
// the deadline eBay reported (or an honest "no due date returned"). This
// module only watches and flags — it never answers a case, refunds, or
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
const OPEN_URLS = {
  return: "https://www.ebay.com/sh/returns",
  case: "https://www.ebay.com/sh/cases",
  feedback: "https://www.ebay.com/sh/overview",
};
const KIND_LABELS = { return: "Return request", case: "Case", feedback: "Negative feedback" };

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
  return sanitize({
    kind: "return",
    externalId,
    status: String(member.state || member.returnState || member.status || "open"),
    createdAt: isoOrNull(member.creationInfo?.creationDate || member.creationDate || member.lastActivityDate),
    deadline: isoOrNull(
      member.sellerResponseDue?.respondByDate ||
        member.responseDueTime ||
        member.statusInfo?.responseDueTime ||
        member.sellerResponseDueDate,
    ),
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
  return sanitize({
    kind: "case",
    externalId,
    status: String(member.caseStatusEnum || member.case_status || "OPEN"),
    createdAt: isoOrNull(member.caseCreationDate || member.creationDate),
    deadline: isoOrNull(member.responseDueDate || member.respondByDate || member.responseByDate),
    itemId: member.itemId ? String(member.itemId) : null,
    title: String(member.itemTitle || member.item?.title || "").trim() || null,
    text: String(member.reason || "").trim() || null,
  });
}

function parseReturns(body) {
  return wrap(body?.members).map(normalizeReturn).filter(Boolean);
}

function parseCases(body) {
  return wrap(body?.members).map(normalizeCase).filter(Boolean);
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
  const [returns, inquiries, openCases, untracked, feedback] = await Promise.all([
    read("returns", () => fetchReturns(options)),
    read("not-received requests", () => fetchInquiries(options)),
    read("cases", () => fetchCases(options)),
    read("untracked orders", () => fetchUntracked(options)),
    read("feedback", () => fetchNegativeFeedback(options)),
  ]);
  return { issues: [...returns, ...inquiries, ...openCases, ...untracked, ...feedback], notes };
}

/** The live list for an outside reader: what it is, the last day, what to do. No buyer details or buyer words. */
function issuesReport({ issues, notes }) {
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
  };
}

/**
 * One watch run. New issues are stored once (first_seen = run date) and become
 * approvals; known issues are counted but never re-flagged.
 */
async function review(db, owner, date, options = {}) {
  const { issues, notes } = await readIssues(options);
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
      `${parts.length ? parts.join(", ") : "No open returns, cases or negative feedback"}; ${fresh.length} new today. Nothing was answered or refunded.` +
      (notes.length ? ` Unavailable: ${notes.join("; ")}.` : ""),
    approvals,
  };
}

/** Every stored issue, newest first, buyer names already stripped. */
async function snapshot(db, owner) {
  const rows = await result(
    db
      .from("postorder_issues")
      .select("kind,external_id,first_seen,payload")
      .eq("tenant_id", owner)
      .order("first_seen", { ascending: false })
      .order("external_id"),
  );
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
  };
}

module.exports = {
  FEEDBACK_LOOKBACK_DAYS,
  KIND_LABELS,
  MARKETPLACE_ID,
  OPEN_URLS,
  appealIssue,
  fetchCases,
  fetchInquiries,
  fetchNegativeFeedback,
  fetchReturns,
  fetchUntracked,
  issuesReport,
  normalizeCase,
  normalizeInquiry,
  normalizeReturn,
  parseCases,
  parseFeedbackXml,
  parseReturns,
  readIssues,
  review,
  sanitize,
  sellerDeadline,
  snapshot,
  untrackedIssue,
  whatToDo,
};
