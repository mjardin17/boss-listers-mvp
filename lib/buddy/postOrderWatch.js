"use strict";
// lib/buddy/postOrderWatch.js
// Returns, cases and negative feedback, flagged the day they appear. Reads
// three eBay sources: the Post-Order return search and case search, and the
// Trading API's feedback for the seller. Each issue carries what to do and
// the deadline eBay reported (or an honest "no due date returned"). This
// module only watches and flags — it never answers a case, refunds, or
// contacts a buyer.
const { tradingHeaders, parseTradingResponse } = require("../ebayBestOffers");
const { pages } = require("./listingReview");
const { buddyLiveHref } = require("../readOnlyFeed");

const MARKETPLACE_ID = "EBAY_US";
const FEEDBACK_LOOKBACK_DAYS = 8;
const FEEDBACK_PAGES = 3;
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
  const text = String(value ?? "").trim();
  return text && Number.isFinite(Date.parse(text)) ? text : null;
};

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
      member.responseDueTime || member.statusInfo?.responseDueTime || member.sellerResponseDueDate,
    ),
    itemId: member.item?.itemId ? String(member.item.itemId) : member.itemId ? String(member.itemId) : null,
    title: String(member.item?.title || member.itemTitle || "").trim() || null,
    text: String(member.reason || "").trim() || null,
  });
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
      Authorization: `Bearer ${accessToken}`,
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

async function fetchReturns(options) {
  const body = await postOrderGet("/post-order/v2/return/search?return_state=ALL_OPEN", options);
  return parseReturns(body);
}

async function fetchCases(options) {
  const body = await postOrderGet("/post-order/v2/casemanagement/search?case_status_filter=OPEN", options);
  return parseCases(body);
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

/**
 * One watch run. New issues are stored once (first_seen = run date) and become
 * approvals; known issues are counted but never re-flagged.
 */
async function review(db, owner, date, options = {}) {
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
  const [returns, cases, feedback] = await Promise.all([
    read("returns", () => fetchReturns(options)),
    read("cases", () => fetchCases(options)),
    read("feedback", () => fetchNegativeFeedback(options)),
  ]);
  const issues = [...returns, ...cases, ...feedback];
  const counts = {
    return: returns.length,
    case: cases.length,
    feedback: feedback.length,
  };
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
    title: `${KIND_LABELS[issue.kind]} — act today`,
    summary: `${issue.title || (issue.itemId ? `eBay item ${issue.itemId}` : `#${issue.externalId}`)}${issue.text ? ` — “${issue.text.slice(0, 120)}”` : ""}. ${whatToDo(issue)}`,
    deadline: issue.deadline,
    openUrl: OPEN_URLS[issue.kind],
  }));
  const parts = Object.entries(counts)
    .filter(([, count]) => count > 0)
    .map(([kind, count]) => `${count} ${KIND_LABELS[kind].toLowerCase()}${count === 1 ? "" : "s"}`);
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
      openUrl: OPEN_URLS[row.kind],
    })),
  };
}

module.exports = {
  FEEDBACK_LOOKBACK_DAYS,
  KIND_LABELS,
  MARKETPLACE_ID,
  OPEN_URLS,
  fetchCases,
  fetchNegativeFeedback,
  fetchReturns,
  normalizeCase,
  normalizeReturn,
  parseCases,
  parseFeedbackXml,
  parseReturns,
  review,
  sanitize,
  snapshot,
  whatToDo,
};
