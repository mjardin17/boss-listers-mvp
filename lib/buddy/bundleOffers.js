"use strict";
// lib/buddy/bundleOffers.js
// Bundle offers for interested buyers. eBay's Negotiation API is the only
// source that knows which listings a buyer watched, viewed or left in a cart:
// find_eligible_items returns listings with interested buyers, and
// send_offer_to_interested_buyers sends them the offer. eBay does not expose
// buyer identities, so one offer goes to every interested buyer of a listing;
// a bundle is 2+ eligible listings that share a category, all covered by one
// discount. Every discount must clear the owner's margin floor. Nothing sends
// without an explicit owner yes, and failures fall back to Seller Hub.
const { coversMargin, economics, floorPrice } = require("./listingHealth");
const { validMargin } = require("./repricing");
const { buddyLiveHref } = require("../readOnlyFeed");

const NEGOTIATION_PATH = "/sell/negotiation/v1";
const MIN_DISCOUNT = 5; // eBay requires at least 5% off
const MAX_DISCOUNT = 25; // Buddy's own safety cap; the margin floor can stop it earlier
const MAX_GROUPS = 6;
const MARKETPLACE_ID = "EBAY_US";
const SELLER_HUB_OFFERS = "https://www.ebay.com/sh/lst/active?pill_status=sioEligible";

const round2 = (n) => Math.round(n * 100) / 100;
const usd = (n) => `$${n.toFixed(2)}`;

/** Listing ids eBay reports as having at least one interested buyer. 204 means none. */
function parseEligibleItems(body) {
  return (Array.isArray(body?.eligibleItems) ? body.eligibleItems : [])
    .map((item) => String(item?.listingId || ""))
    .filter((id) => /^\d{6,20}$/.test(id));
}

async function fetchEligibleListings({
  token,
  request = fetch,
  env = process.env,
  marketplaceId = MARKETPLACE_ID,
  base,
} = {}) {
  if (!token) throw Error("eBay is not connected.");
  const host =
    base || (env.EBAY_ENVIRONMENT === "sandbox" ? "https://api.sandbox.ebay.com" : "https://api.ebay.com");
  const res = await request(`${host}${NEGOTIATION_PATH}/find_eligible_items?limit=200`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      "X-EBAY-C-MARKETPLACE-ID": marketplaceId,
    },
    signal: AbortSignal.timeout(25000),
  });
  if (res.status === 204) return [];
  if (!res.ok) throw Error(`eBay find_eligible_items failed (HTTP ${res.status}).`);
  return parseEligibleItems(await res.json());
}

/** The single-listing payload Negotiation API accepts (one offer per call). */
function buildOfferPayload({ listingId, discountPct, message, marketplaceId = MARKETPLACE_ID }) {
  const pct = Number(discountPct);
  if (!/^\d{6,20}$/.test(String(listingId || ""))) throw Error("A valid eBay listing id is required.");
  if (!Number.isInteger(pct) || pct < MIN_DISCOUNT || pct > MAX_DISCOUNT) {
    throw Error(`Discount must be a whole percent between ${MIN_DISCOUNT} and ${MAX_DISCOUNT}.`);
  }
  if (typeof message !== "string" || !message.trim() || message.length > 2000) {
    throw Error("The offer message must be 1–2,000 characters with no contact information.");
  }
  return {
    message: message.trim(),
    allowCounterOffer: false,
    offeredItems: [{ listingId: String(listingId), discountPercentage: String(pct), quantity: 1 }],
    marketplaceId,
  };
}

async function sendOffer({
  token,
  payload,
  request = fetch,
  env = process.env,
  base,
  marketplaceId = MARKETPLACE_ID,
}) {
  if (!token) throw Error("eBay is not connected.");
  const host =
    base || (env.EBAY_ENVIRONMENT === "sandbox" ? "https://api.sandbox.ebay.com" : "https://api.ebay.com");
  const res = await request(`${host}${NEGOTIATION_PATH}/send_offer_to_interested_buyers`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      "Content-Type": "application/json",
      "X-EBAY-C-MARKETPLACE-ID": marketplaceId,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(25000),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const detail = body?.errors
      ?.map((e) => e.longMessage || e.message || e.errorId)
      .filter(Boolean)
      .join("; ");
    throw Error(detail || `eBay send offer failed (HTTP ${res.status}).`);
  }
  return {
    sent: (body?.offers || []).length,
    offers: (body?.offers || []).map((o) => ({
      offerId: String(o?.offerId || ""),
      offerStatus: String(o?.offerStatus || "PENDING"),
    })),
  };
}

/** The largest whole-percent discount that still clears the margin floor for every listing. */
function discountFor(rows, marginPct) {
  if (!validMargin(marginPct)) return null;
  const priceOf = (row) => row.l.listed_price ?? row.p.price;
  for (let pct = MAX_DISCOUNT; pct >= MIN_DISCOUNT; pct -= 1) {
    const ok = rows.every((row) => {
      const price = priceOf(row);
      if (!(price > 0)) return false;
      const after = economics(row.p, row.l, price * (1 - pct / 100));
      return after != null && coversMargin(row.p, after, marginPct);
    });
    if (ok) return pct;
  }
  return null;
}

/** Plain offer text: titles only. eBay forbids contact details and links in offer messages. */
function messageFor(rows, discountPct) {
  const titles = rows
    .map((row) => row.p.title || row.p.sku)
    .slice(0, 5)
    .join("; ");
  return `Thanks for looking! Take ${discountPct}% off any of these while the offer lasts: ${titles}.`;
}

/**
 * Group eligible listings into category bundles, dropping any listing whose
 * cost cannot cover even the minimum discount.
 */
function bundles(rows, eligibleIds, marginPct) {
  const eligible = new Set((eligibleIds || []).map(String));
  const candidates = [];
  for (const { p, live } of rows.values()) {
    for (const l of live) {
      if (
        l.marketplace !== "ebay" ||
        !/^\d{6,20}$/.test(String(l.listing_id || "")) ||
        !eligible.has(String(l.listing_id))
      )
        continue;
      if (floorPrice(p, l, marginPct) == null) continue;
      if (!(Number(p.quantity) > Number(p.reserved_quantity || 0))) continue;
      candidates.push({ p, l });
    }
  }
  const viable = candidates.filter((row) => discountFor([row], marginPct) != null);
  const groups = new Map();
  for (const row of viable) {
    const name = row.p.category || "Uncategorized";
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(row);
  }
  return [...groups.entries()]
    .map(([category, groupRows]) => ({ category, rows: groupRows }))
    .filter((group) => group.rows.length >= 2)
    .sort((a, b) => b.rows.length - a.rows.length || a.category.localeCompare(b.category))
    .slice(0, MAX_GROUPS)
    .map((group) => {
      const discountPct = discountFor(group.rows, marginPct);
      return {
        category: group.category,
        discountPct,
        offers: group.rows.map((row) => {
          const price = round2(Number(row.l.listed_price ?? row.p.price));
          return {
            listingId: String(row.l.listing_id),
            sku: row.p.sku,
            title: row.p.title || row.p.sku,
            key: row.l.id || `ebay:${row.l.listing_id}`,
            from: price,
            discountPct,
            offerPrice: round2(price * (1 - discountPct / 100)),
            floor: floorPrice(row.p, row.l, marginPct),
            marginPct,
            marketplaceId: MARKETPLACE_ID,
          };
        }),
        message: messageFor(group.rows, discountPct),
      };
    })
    .filter((bundle) => bundle.discountPct != null);
}

async function result(query) {
  const { data, error } = await query;
  if (error) throw Error("Bundle offer storage unavailable");
  return data;
}

/** Read the owner's saved margin without assuming a default. */
async function readMargin(db, owner) {
  const { data, error } = await db
    .from("pricing_settings")
    .select("margin_pct")
    .eq("tenant_id", owner)
    .maybeSingle();
  if (error) throw Error("Pricing settings unavailable");
  const pct = data && data.margin_pct != null ? Number(data.margin_pct) : null;
  return validMargin(pct) ? pct : null;
}

async function snapshot(db, owner, date) {
  const rows = await result(
    db
      .from("bundle_offers")
      .select("id,state,offer,run_date")
      .eq("tenant_id", owner)
      .eq("run_date", date)
      .order("id"),
  );
  return {
    date,
    href: buddyLiveHref(),
    items: rows.map(({ id, state, offer, run_date: _, ...fields }) => ({ id, state, ...fields })),
  };
}

async function review(db, owner, date, rows, { token, request, base } = {}) {
  const marginPct = await readMargin(db, owner);
  if (!validMargin(marginPct))
    return {
      detail: "Set your minimum margin in Buddy Live first; no bundle offers were drafted.",
      approvals: [],
    };
  let eligibleIds = [];
  try {
    eligibleIds = await fetchEligibleListings({ token, request, base });
  } catch {
    return {
      detail:
        "eBay eligible-interest check unavailable. Reconnect eBay with the Negotiation scope; nothing was drafted.",
      approvals: [],
    };
  }
  if (!eligibleIds.length)
    return {
      detail: "No eBay listings have interested buyers right now, so there is nothing to bundle.",
      approvals: [],
    };
  const decidedRows = await result(
    db.from("bundle_offers").select("listing_key,state").eq("tenant_id", owner).neq("state", "pending"),
  );
  // Any earlier decision — approved, sent, failed or declined — keeps the
  // listing out of today's drafts so a buyer is never offered twice.
  const decided = new Set((decidedRows || []).map((r) => r.listing_key));
  const found = bundles(rows, eligibleIds, marginPct).filter((bundle) =>
    bundle.offers.some((o) => !decided.has(o.key)),
  );
  const inserts = [];
  for (const bundle of found)
    for (const offer of bundle.offers) {
      if (decided.has(offer.key)) continue;
      inserts.push({
        tenant_id: owner,
        run_date: date,
        listing_key: offer.key,
        offer: {
          ...offer,
          category: bundle.category,
          message: bundle.message,
          count: bundle.offers.length,
          reason:
            `Bundle of ${bundle.offers.length} interested-buyer listings in ${bundle.category}: ${usd(offer.from)} → ${usd(offer.offerPrice)} at ${bundle.discountPct}% off` +
            ` (floor ${usd(offer.floor)} at ${marginPct}% margin). eBay sends it to every buyer who watched or viewed the listing. Your yes sends it.`,
        },
      });
    }
  if (inserts.length)
    await result(
      db
        .from("bundle_offers")
        .upsert(inserts, { onConflict: "tenant_id,run_date,listing_key", ignoreDuplicates: true }),
    );
  return {
    detail:
      `${eligibleIds.length} eligible listings checked; ${found.length} bundle${found.length === 1 ? "" : "s"} of 2+ interested-buyer listings drafted at up to ${MAX_DISCOUNT}% off within the ${marginPct}% margin floor.` +
      ` Offers send only on your yes and only where eBay still allows them.`,
    approvals: inserts.length
      ? [
          {
            type: "bundle_offers",
            title: "Bundle offers",
            summary: `Review ${inserts.length} bundle offer drafts. Nothing was sent.`,
            href: "/buddy-live#bundles",
          },
        ]
      : [],
  };
}

/**
 * Apply one owner decision. Approve marks the offer and performs the eBay send
 * for its listing; any eBay failure is recorded as `failed` with the prepared
 * message so it can be sent from Seller Hub by hand.
 */
async function decide(db, owner, date, id, decision, { token, request, base } = {}) {
  if (!["approve", "decline"].includes(decision)) throw Error("Invalid decision");
  if (decision === "decline")
    return {
      state: await result(db.rpc("decide_bundle", { t: owner, d: date, offer_id: id, approve: false })),
    };
  const stored = await result(
    db
      .from("bundle_offers")
      .select("id,offer")
      .eq("tenant_id", owner)
      .eq("run_date", date)
      .eq("id", id)
      .eq("state", "pending")
      .single(),
  );
  const offer = stored?.offer || {};
  const state = await result(db.rpc("decide_bundle", { t: owner, d: date, offer_id: id, approve: true }));
  if (state !== "approved") return { state };
  try {
    const outcome = await sendOffer({
      token,
      request,
      base,
      marketplaceId: offer.marketplaceId,
      payload: buildOfferPayload({
        listingId: offer.listingId,
        discountPct: offer.discountPct,
        message: offer.message,
      }),
    });
    await result(
      db
        .from("bundle_offers")
        .update({ state: "sent", offer: { ...offer, result: outcome } })
        .eq("tenant_id", owner)
        .eq("id", id),
    );
    return { state: "sent", ...outcome };
  } catch (error) {
    const detail = String(error?.message || error).slice(0, 240);
    await result(
      db
        .from("bundle_offers")
        .update({ state: "failed", offer: { ...offer, error: detail } })
        .eq("tenant_id", owner)
        .eq("id", id),
    );
    return {
      state: "failed",
      error: `${detail} Send it by hand in Seller Hub → Send offers – eligible. Prepared message: ${offer.message}`,
      sellerHub: SELLER_HUB_OFFERS,
    };
  }
}

module.exports = {
  MAX_DISCOUNT,
  MIN_DISCOUNT,
  SELLER_HUB_OFFERS,
  buildOfferPayload,
  bundles,
  decide,
  discountFor,
  fetchEligibleListings,
  messageFor,
  parseEligibleItems,
  readMargin,
  review,
  sendOffer,
  snapshot,
};
