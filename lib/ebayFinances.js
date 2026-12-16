"use strict";
// lib/ebayFinances.js
// eBay Finances: what eBay took from each sale, what shipping labels cost, and refunds.
// One paged read of the Finances transaction API with the owner's existing eBay token
// (no extra permission was needed when checked live on 2026-12-15). The result is cached in ebay_finance_transactions so every screen
// reads the same numbers. A missing permission never throws: it is stored as needs_reconnect
// and shows up as a one-tap reconnect on the needs-you list.
//
// Shippo label costs are NOT read here; they already live in label_purchases.

const { matchSoldRows } = require("./soldRowMatch");

const FINANCES_PATH = "/sell/finances/v1/transaction";
const TRANSACTION_TYPES = ["SALE", "REFUND", "SHIPPING_LABEL", "NON_SALE_CHARGE"];
const WINDOW_DAYS = 120;
const PAGE = 200;
const MAX_PAGES = 25;
const WRITE_CHUNK = 500;
const READ_CHUNK = 500;
const DAY = 86400000;
const RECONNECT_HREF = "/connected-accounts?connect=ebay";
// Fee types that are the final value fee. Other fees on a sale are "other fees".
const FINAL_VALUE_TYPES = new Set(["FINAL_VALUE_FEE", "FINAL_VALUE_FEE_FIXED_PER_ORDER", "FINAL_VALUE_SHIPPING_FEE"]);

const HOUR = 3600000;
const REFRESH_MS = 6 * HOUR; // how often a good read is repeated
const RETRY_MS = HOUR; // how soon a failed read is tried again

/** Finances answers on apiz, not api: api.ebay.com says 404 for every Finances call. */
const financesHost = (env = process.env) =>
  env.EBAY_ENVIRONMENT === "sandbox" ? "https://apiz.sandbox.ebay.com" : "https://apiz.ebay.com";

const round2 = (n) => Math.round(n * 100) / 100;
const money = (node) => {
  if (node == null || node === "") return null;
  const n = Number(typeof node === "object" ? node.value : node);
  return Number.isFinite(n) ? round2(n) : null;
};
const asIso = (value) => {
  const ms = Date.parse(String(value || ""));
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};

class FinanceError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** One eBay Finances transaction, reduced to the amounts profit needs. Null when it has no ID. */
function parseFinanceTransaction(row) {
  const transactionId = String(row?.transactionId || "").trim();
  if (!transactionId) return null;
  const transactionType = String(row.transactionType || "").toUpperCase();
  const bookingEntry = String(row.bookingEntry || "").toUpperCase();
  const feeLines = [];
  for (const line of Array.isArray(row.orderLineItems) ? row.orderLineItems : []) {
    for (const fee of Array.isArray(line?.marketplaceFees) ? line.marketplaceFees : []) {
      const amount = money(fee?.amount);
      if (amount != null) feeLines.push({ feeType: String(fee.feeType || "OTHER_FEES").toUpperCase(), amount });
    }
  }
  const amount = money(row.amount) ?? 0;
  const totalFee = money(row.totalFeeAmount) ?? (feeLines.length ? round2(feeLines.reduce((s, f) => s + f.amount, 0)) : null);
  let finalValueFee = 0;
  let otherFee = 0;
  if (transactionType === "SALE") {
    if (feeLines.length) {
      finalValueFee = round2(feeLines.filter((f) => FINAL_VALUE_TYPES.has(f.feeType)).reduce((s, f) => s + f.amount, 0));
    } else if (totalFee) {
      // No per-line split came back: the whole fee is treated as the final value fee.
      finalValueFee = totalFee;
    }
    otherFee = Math.max(0, round2((totalFee || 0) - finalValueFee));
  } else if (transactionType === "NON_SALE_CHARGE") {
    // A fee charged to the seller (for example an ad fee). A CREDIT reverses it.
    otherFee = round2(amount * (bookingEntry === "CREDIT" ? -1 : 1));
    if (!feeLines.length && row.feeType) feeLines.push({ feeType: String(row.feeType).toUpperCase(), amount });
  }
  return {
    transactionId,
    orderId: String(row.orderId || "").trim() || null,
    transactionType,
    bookingEntry,
    transactionDate: asIso(row.transactionDate),
    amount,
    currency: String(row.amount?.currency || "USD").toUpperCase(),
    totalFee,
    feeBasis: money(row.totalFeeBasisAmount),
    tax: money(row.eBayCollectedTaxAmount),
    finalValueFee,
    otherFee,
    feeLines: feeLines.slice(0, 20),
  };
}

/**
 * Every transaction in the window, all four types, paged. 204 (nothing in range) is an empty list.
 * A 401 or 403 means the saved login was refused, which almost always means the Finances
 * permission was never approved: that raises a finances_scope error the caller turns into a reconnect.
 */
async function fetchFinanceRows({ token, since, until = new Date().toISOString(), request = fetch, env = process.env, base }) {
  if (!token) throw new FinanceError("not_connected", "eBay is not connected.");
  const host = base || financesHost(env);
  const rows = [];
  for (const type of TRANSACTION_TYPES) {
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const query = new URLSearchParams({
        filter: `transactionDate:[${since}..${until}],transactionType:{${type}}`,
        limit: String(PAGE),
        offset: String(page * PAGE),
      });
      const res = await request(`${host}${FINANCES_PATH}?${query}`, {
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
        signal: AbortSignal.timeout(25000),
      });
      if (res.status === 204) break;
      if (res.status === 401 || res.status === 403)
        throw new FinanceError("finances_scope", `eBay refused the Finances read (HTTP ${res.status}).`);
      if (!res.ok) throw new FinanceError("finances_unavailable", `eBay Finances unavailable (HTTP ${res.status}).`);
      const body = await res.json();
      const batch = Array.isArray(body?.transactions) ? body.transactions : [];
      for (const row of batch) {
        const parsed = parseFinanceTransaction(row);
        if (parsed) rows.push(parsed);
      }
      if (batch.length < PAGE) break;
    }
  }
  return rows;
}

/**
 * Per order: what eBay charged (fees), what it collected (tax), the total the buyer paid,
 * the eBay label cost, and whether it was refunded. USD only.
 */
function summarizeFinanceByOrder(rows) {
  const out = new Map();
  for (const row of rows || []) {
    if (!row || !row.orderId || String(row.currency || "USD") !== "USD") continue;
    const s =
      out.get(row.orderId) ||
      {
        sold: false,
        saleDate: null,
        feeBasis: null,
        tax: null,
        finalValueFee: 0,
        otherFee: 0,
        feesKnown: true,
        hasEbayLabel: false,
        ebayLabelCost: 0,
        refunded: false,
        refundAmount: 0,
      };
    out.set(row.orderId, s);
    const type = String(row.transactionType || "").toUpperCase();
    const debit = String(row.bookingEntry || "").toUpperCase() !== "CREDIT";
    const amount = Math.abs(Number(row.amount) || 0);
    if (type === "SALE") {
      s.sold = true;
      if (row.totalFee == null) s.feesKnown = false;
      if (row.transactionDate && (!s.saleDate || row.transactionDate < s.saleDate)) s.saleDate = row.transactionDate;
      if (row.feeBasis != null) s.feeBasis = round2((s.feeBasis || 0) + row.feeBasis);
      if (row.tax != null) s.tax = round2((s.tax || 0) + row.tax);
      s.finalValueFee = round2(s.finalValueFee + (Number(row.finalValueFee) || 0));
      s.otherFee = round2(s.otherFee + (Number(row.otherFee) || 0));
    } else if (type === "REFUND") {
      s.refunded = true;
      s.refundAmount = round2(s.refundAmount + amount);
    } else if (type === "SHIPPING_LABEL") {
      s.hasEbayLabel = true;
      s.ebayLabelCost = round2(s.ebayLabelCost + (debit ? Number(row.amount) || 0 : -(Number(row.amount) || 0)));
    } else if (type === "NON_SALE_CHARGE") {
      s.otherFee = round2(s.otherFee + (Number(row.otherFee) || 0));
    }
  }
  return out;
}

const dbRowFor = (tenantId, fetchedAt) => (row) => ({
  tenant_id: tenantId,
  transaction_id: row.transactionId,
  order_id: row.orderId,
  transaction_type: row.transactionType,
  booking_entry: row.bookingEntry || null,
  transaction_date: row.transactionDate,
  amount: row.amount,
  currency: row.currency,
  total_fee: row.totalFee,
  fee_basis: row.feeBasis,
  tax: row.tax,
  final_value_fee: row.finalValueFee,
  other_fee: row.otherFee,
  fee_lines: row.feeLines,
  fetched_at: fetchedAt,
});

/** Turns cached database rows back into the shape summarizeFinanceByOrder reads. */
function financeRowFromDb(r) {
  const num = (v) => (v == null ? null : Number(v));
  return {
    transactionId: r.transaction_id,
    orderId: r.order_id || null,
    transactionType: String(r.transaction_type || "").toUpperCase(),
    bookingEntry: String(r.booking_entry || "").toUpperCase(),
    transactionDate: r.transaction_date || null,
    amount: Number(r.amount) || 0,
    currency: r.currency || "USD",
    totalFee: num(r.total_fee),
    feeBasis: num(r.fee_basis),
    tax: num(r.tax),
    finalValueFee: Number(r.final_value_fee) || 0,
    otherFee: Number(r.other_fee) || 0,
  };
}

/** Reads every row of a query by pages. makeQuery must return a fresh builder each call. */
async function readAll(makeQuery) {
  const rows = [];
  for (;;) {
    const { data, error } = await makeQuery().range(rows.length, rows.length + READ_CHUNK - 1);
    if (error) throw new Error(error.message || "read failed");
    rows.push(...(data || []));
    if (!data || data.length < READ_CHUNK) return rows;
  }
}

async function writeState(db, tenantId, state) {
  const { error } = await db
    .from("ebay_finance_sync")
    .upsert({ tenant_id: tenantId, ...state, updated_at: new Date().toISOString() }, { onConflict: "tenant_id" });
  if (error) throw new Error(error.message || "sync state could not be saved");
}

/** The saved result of the last Finances read, or null when none has run. */
async function readFinanceState(db, tenantId) {
  const { data, error } = await db
    .from("ebay_finance_sync")
    .select("status,detail,last_attempt_at,last_synced_at,rows_read")
    .eq("tenant_id", tenantId)
    .limit(1)
    .maybeSingle();
  if (error) return null;
  return data || null;
}

/** Cached Finances rows from `sinceIso` on, normalized. Throws when the cache table cannot be read. */
async function readFinanceRows(db, tenantId, sinceIso) {
  const rows = await readAll(() =>
    db
      .from("ebay_finance_transactions")
      .select("transaction_id,order_id,transaction_type,booking_entry,transaction_date,amount,currency,total_fee,fee_basis,tax,final_value_fee,other_fee")
      .eq("tenant_id", tenantId)
      .gte("transaction_date", sinceIso)
      .order("transaction_id"),
  );
  return rows.map(financeRowFromDb);
}

/** Shippo label purchases from `sinceIso` on: { marketplace_order_id, amount }. */
async function readLabelPurchases(db, tenantId, sinceIso) {
  return readAll(() =>
    db
      .from("label_purchases")
      .select("marketplace_order_id,amount,purchased_at")
      .eq("tenant_id", tenantId)
      .gte("purchased_at", sinceIso)
      .order("id"),
  );
}

/** What eBay Finances said and what that means, in plain words, for the approval list. */
function stateForError(error, skipReason) {
  if (error?.code === "not_connected" || skipReason)
    return {
      status: "needs_reconnect",
      detail: "eBay is not connected, so fees and label costs cannot be read yet. Connect eBay once to fix this.",
    };
  if (error?.code === "finances_scope")
    return {
      status: "needs_reconnect",
      detail:
        "The eBay login does not have the Finances permission, so fees and label costs cannot be read. Reconnect eBay and approve Finances.",
    };
  return {
    status: "unavailable",
    detail: `eBay Finances could not be read right now (${String(error?.message || error).slice(0, 80)}). It tries again on the next Morning Run.`,
  };
}

/** Matches new sold inventory rows (stock decrements with no order ID) to eBay orders. Returns counts. */
async function matchSoldInventory({ db, tenantId, sinceIso, now, dryRun = false }) {
  const [events, products, orders, matches] = await Promise.all([
    readAll(() =>
      db
        .from("inventory_events")
        .select("id,sku,source,qty_before,qty_after,created_at")
        .eq("tenant_id", tenantId)
        .in("source", ["reconcile", "ebay"])
        .gte("created_at", sinceIso)
        .order("id"),
    ),
    readAll(() => db.from("products").select("sku,title,price").eq("tenant_id", tenantId).order("id")),
    readAll(() =>
      db
        .from("orders")
        .select("marketplace_order_id,sold_at,order_status,order_items(sku,title,quantity,unit_price,subtotal)")
        .eq("tenant_id", tenantId)
        .eq("marketplace", "ebay")
        .gte("sold_at", sinceIso)
        .order("id"),
    ),
    readAll(() =>
      db
        .from("inventory_sale_matches")
        .select("inventory_event_id,marketplace_order_id,confidence")
        .eq("tenant_id", tenantId)
        .order("id"),
    ),
  ]);
  const decided = new Set(matches.map((m) => String(m.inventory_event_id)));
  const claimed = new Set(
    matches.filter((m) => m.confidence === "confident" || m.confidence === "confirmed").map((m) => String(m.marketplace_order_id)),
  );
  const productBySku = new Map(products.map((p) => [String(p.sku || "").toLowerCase(), p]));
  const soldRows = events
    .filter((e) => !decided.has(String(e.id)) && Number(e.qty_before) > Number(e.qty_after))
    .map((e) => {
      const product = productBySku.get(String(e.sku || "").toLowerCase());
      return {
        id: String(e.id),
        sku: e.sku,
        title: product?.title || "",
        soldAt: e.created_at,
        quantity: Number(e.qty_before) - Number(e.qty_after),
        askPrice: Number(product?.price) > 0 ? Number(product.price) : null,
      };
    });
  const candidates = orders
    .filter((o) => !claimed.has(String(o.marketplace_order_id)) && String(o.order_status || "").toLowerCase() !== "cancelled")
    .map((o) => ({
      orderId: String(o.marketplace_order_id),
      soldAt: o.sold_at,
      lines: (o.order_items || []).map((l) => ({
        sku: l.sku,
        title: l.title,
        quantity: Number(l.quantity) || 1,
        total: l.subtotal != null ? Number(l.subtotal) : Number(l.unit_price) * (Number(l.quantity) || 1),
      })),
    }));
  const result = matchSoldRows({ soldRows, orders: candidates });
  const pendingBefore = matches.filter((m) => m.confidence === "unsure").length;
  if (!dryRun) {
    const rows = [
      ...result.confident.map((m) => ({ ...m, confidence: "confident", decided_by: "auto" })),
      ...result.unsure.map((m) => ({ ...m, confidence: "unsure", decided_by: null })),
    ].map((m) => ({
      tenant_id: tenantId,
      inventory_event_id: Number(m.soldRowId),
      sku: m.sku,
      marketplace: "ebay",
      marketplace_order_id: m.orderId,
      confidence: m.confidence,
      score: m.score,
      reasons: m.reasons,
      decided_by: m.decided_by,
      updated_at: new Date(now).toISOString(),
    }));
    for (let i = 0; i < rows.length; i += WRITE_CHUNK) {
      const { error } = await db
        .from("inventory_sale_matches")
        .upsert(rows.slice(i, i + WRITE_CHUNK), { onConflict: "tenant_id,inventory_event_id", ignoreDuplicates: true });
      if (error) throw new Error(error.message || "sale matches could not be saved");
    }
  }
  return {
    confident: result.confident.length,
    newUnsure: result.unsure.length,
    pendingUnsure: pendingBefore + result.unsure.length,
  };
}

/** One sync: read Finances, cache it, match sold rows, record the status. Never throws for eBay problems. */
async function syncEbayFinances({
  db,
  tenantId,
  token,
  skipReason = "",
  request = fetch,
  base,
  env = process.env,
  now = Date.now(),
  dryRun = false,
} = {}) {
  const sinceIso = new Date(now - WINDOW_DAYS * DAY).toISOString();
  const attemptAt = new Date(now).toISOString();
  let rows;
  try {
    rows = await fetchFinanceRows({ token: skipReason ? "" : token, since: sinceIso, until: attemptAt, request, base, env });
  } catch (error) {
    const state = stateForError(error, skipReason);
    if (!dryRun) await writeState(db, tenantId, { status: state.status, detail: state.detail, last_attempt_at: attemptAt }).catch(() => {});
    return {
      status: "skipped",
      detail: state.detail,
      ...(state.status === "needs_reconnect"
        ? { approvals: [{ type: "connection", title: "Reconnect eBay for fees and label costs", summary: state.detail, href: RECONNECT_HREF }] }
        : {}),
    };
  }
  try {
    if (!dryRun) {
      const fetchedAt = attemptAt;
      const dbRows = rows.map(dbRowFor(tenantId, fetchedAt));
      for (let i = 0; i < dbRows.length; i += WRITE_CHUNK) {
        const { error } = await db
          .from("ebay_finance_transactions")
          .upsert(dbRows.slice(i, i + WRITE_CHUNK), { onConflict: "tenant_id,transaction_id" });
        if (error) throw new Error(error.message || "finance rows could not be saved");
      }
      await writeState(db, tenantId, {
        status: "ok",
        detail: null,
        last_attempt_at: attemptAt,
        last_synced_at: attemptAt,
        rows_read: rows.length,
      });
    }
  } catch (error) {
    return {
      status: "skipped",
      detail: `eBay Finances was read, but the cache could not be saved (${String(error.message || error).slice(0, 100)}). Apply the eBay finances migration (202612140001) to store it.`,
    };
  }
  let matchNote = "";
  let matches = { confident: 0, newUnsure: 0, pendingUnsure: 0 };
  try {
    matches = await matchSoldInventory({ db, tenantId, sinceIso, now, dryRun });
  } catch (error) {
    matchNote = ` Sold-row matching was skipped (${String(error.message || error).slice(0, 80)}).`;
  }
  const approvals = [];
  if (matches.pendingUnsure > 0)
    approvals.push({
      type: "sale_match",
      title: "Confirm sale matches",
      summary: `${matches.pendingUnsure} sold item${matches.pendingUnsure === 1 ? " may match" : "s may match"} more than one eBay order. Confirm or reject on Costs.`,
      href: "/costs#sale-matches",
    });
  return {
    detail:
      `eBay Finances read: ${rows.length} transaction${rows.length === 1 ? "" : "s"} (fees, label costs, refunds). ` +
      `${matches.confident} sold row${matches.confident === 1 ? "" : "s"} matched automatically, ` +
      `${matches.pendingUnsure} still need a yes from you.${matchNote}`,
    ...(approvals.length ? { approvals } : {}),
  };
}

/**
 * Fee step of the 15-minute sync: reads Finances when the saved copy is six hours old (one hour after a failed read).
 * Null when nothing is due. Never throws: the stock sync must finish whatever happens here.
 */
async function feesStep({ db, tenantId, getToken, now = Date.now(), sync = syncEbayFinances }) {
  try {
    const state = await readFinanceState(db, tenantId);
    const age = now - Date.parse(state?.last_attempt_at || 0);
    if (state && age < (state.status === "ok" ? REFRESH_MS : RETRY_MS)) return null;
    const out = await sync({ db, tenantId, token: await getToken(), now });
    return out.status === "skipped" ? { failed: [{ reason: `eBay fees: ${out.detail}` }] } : { detail: out.detail, failed: [] };
  } catch (error) {
    return { failed: [{ reason: `eBay fees: ${String(error?.message || error).slice(0, 200)}` }] };
  }
}

/** Sold rows still waiting for Josh, newest first, for the costs page and the needs-you list. */
async function readUnsureMatches(db, tenantId, limit = 50) {
  const { data, error } = await db
    .from("inventory_sale_matches")
    .select("id,sku,marketplace_order_id,score,reasons,created_at")
    .eq("tenant_id", tenantId)
    .eq("confidence", "unsure")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error(error.message || "sale matches could not be read");
  return data || [];
}

/**
 * Needs-you items for the finance side, in the same shape as the other needs-you items.
 * A missing Finances permission becomes a one-tap reconnect (kind connection); unsure
 * sold-row matches become one review item (kind setting). Never throws: returns [] on any read problem.
 */
async function financeNeeds(db, tenantId) {
  const items = [];
  try {
    const state = await readFinanceState(db, tenantId);
    if (state?.status === "needs_reconnect")
      items.push({
        id: "connection-ebay-finances",
        kind: "connection",
        title: "Reconnect eBay for fees and label costs",
        why: state.detail || "Reconnect eBay and approve Finances so true profit can include eBay fees and label costs.",
        actionUrl: RECONNECT_HREF,
      });
  } catch { /* skip */ }
  try {
    const { data, error } = await db
      .from("inventory_sale_matches")
      .select("id")
      .eq("tenant_id", tenantId)
      .eq("confidence", "unsure")
      .limit(500);
    const count = error ? 0 : (data || []).length;
    if (count > 0)
      items.push({
        id: "sale-match-review",
        kind: "setting",
        title: `Confirm ${count} sale match${count === 1 ? "" : "es"}`,
        why: "These sold items may match more than one eBay order. Confirm or reject each on the costs screen so true profit uses the right fees.",
        actionUrl: "/costs#sale-matches",
      });
  } catch { /* skip */ }
  return items;
}

/** Josh's yes or no on an unsure match. Only an unsure row can change. */
async function decideSaleMatch(db, tenantId, id, action) {
  const confidence = action === "confirm" ? "confirmed" : action === "reject" ? "rejected" : null;
  if (!confidence) throw Object.assign(new Error('Use "confirm" or "reject".'), { statusCode: 400 });
  const { data, error } = await db
    .from("inventory_sale_matches")
    .update({ confidence, decided_by: "josh", updated_at: new Date().toISOString() })
    .eq("tenant_id", tenantId)
    .eq("id", id)
    .eq("confidence", "unsure")
    .select("id");
  if (error) throw new Error(error.message || "The match could not be saved");
  if (!(data || []).length) throw Object.assign(new Error("That match is no longer waiting for a decision."), { statusCode: 409 });
  return { id, confidence };
}

module.exports = {
  feesStep,
  financesHost,
  FinanceError,
  readAll,
  RECONNECT_HREF,
  TRANSACTION_TYPES,
  WINDOW_DAYS,
  decideSaleMatch,
  financeNeeds,
  fetchFinanceRows,
  financeRowFromDb,
  matchSoldInventory,
  parseFinanceTransaction,
  readFinanceRows,
  readFinanceState,
  readLabelPurchases,
  readUnsureMatches,
  stateForError,
  summarizeFinanceByOrder,
  syncEbayFinances,
};
