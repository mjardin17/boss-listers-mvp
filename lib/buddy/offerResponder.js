"use strict";
// lib/buddy/offerResponder.js
// eBay Best Offer auto-responder. The owner sets an accept price per item and
// turns the rule on; Buddy then answers pending offers for that item on its own:
// accept at or above the accept price, counter between the 25% margin floor and
// that price, decline below the floor. Rules start OFF. Every action is logged
// with a plain-words reason; anything it could not do is reported, never hidden.
const { fetchOpenBestOffers, respondToBestOffer } = require("../ebayBestOffers");
const { floorPrice } = require("./listingHealth");
const { validMargin } = require("./repricing");
const { loadRows } = require("./listingReview");

const round2 = (n) => Math.round(n * 100) / 100;
const usd = (n) => `$${Number(n).toFixed(2)}`;

/** A rule price the owner may set: a positive amount in cents. */
function validAcceptPrice(n) {
  return (
    Number.isFinite(Number(n)) && Number(n) > 0 && Number(n) < 1000000 && round2(Number(n)) === Number(n)
  );
}

/**
 * The one decision. `floor` is the item's margin floor (a missing floor is a
 * skip, never an action). The counter always lands between the floor and the
 * accept price, and never below the buyer's own offer.
 */
function decideOffer({ buyerPrice, acceptPrice, floor }) {
  const offer = Number(buyerPrice);
  const accept = Number(acceptPrice);
  if (!Number.isFinite(offer) || offer <= 0)
    return {
      action: "skip",
      counterPrice: null,
      reason: "The offer had no usable price, so nothing was sent.",
    };
  if (!validAcceptPrice(accept))
    return {
      action: "skip",
      counterPrice: null,
      reason: "The accept price is not set correctly, so nothing was sent.",
    };
  if (!Number.isFinite(floor) || floor <= 0)
    return {
      action: "skip",
      counterPrice: null,
      reason: `No margin floor for this item (add what it cost you), so the offer of ${usd(offer)} was left for you.`,
    };
  if (floor > accept)
    return {
      action: "skip",
      counterPrice: null,
      reason: `The accept price ${usd(accept)} is at or below the ${usd(floor)} margin floor — fix the rule; the offer of ${usd(offer)} was left for you.`,
    };
  if (offer >= accept) {
    return {
      action: "accept",
      counterPrice: null,
      reason: `Offer of ${usd(offer)} meets your accept price of ${usd(accept)} — accepted.`,
    };
  }
  if (offer < floor) {
    return {
      action: "decline",
      counterPrice: null,
      reason: `Offer of ${usd(offer)} is below the ${usd(floor)} margin floor — declined.`,
    };
  }
  const counter = Math.min(accept, Math.max(floor, round2((offer + accept) / 2)));
  if (counter >= accept) {
    return {
      action: "accept",
      counterPrice: null,
      reason: `Offer of ${usd(offer)} was within a cent or two of your accept price — accepted at ${usd(accept)}.`,
    };
  }
  return {
    action: "counter",
    counterPrice: counter,
    reason: `Offer of ${usd(offer)} is below your ${usd(accept)} accept price but above the ${usd(floor)} margin floor — countered at ${usd(counter)}.`,
  };
}

/** The owner's saved rules plus the newest actions. */
async function snapshot(db, owner) {
  const { data: rules, error } = await db
    .from("offer_rules")
    .select("sku,accept_price,enabled,updated_at")
    .eq("tenant_id", owner)
    .order("sku");
  if (error) throw Error("Offer rule storage unavailable");
  const { data: actions, error: actionsError } = await db
    .from("offer_actions")
    .select("offer_id,listing_id,sku,action,buyer_price,counter_price,reason,outcome,created_at")
    .eq("tenant_id", owner)
    .order("created_at", { ascending: false })
    .limit(25);
  if (actionsError) throw Error("Offer action storage unavailable");
  return {
    rules: (rules || []).map((row) => ({
      sku: row.sku,
      acceptPrice: Number(row.accept_price),
      enabled: row.enabled === true,
      updatedAt: row.updated_at,
    })),
    actions: (actions || []).map((row) => ({
      offerId: row.offer_id,
      listingId: row.listing_id,
      sku: row.sku,
      action: row.action,
      buyerPrice: row.buyer_price == null ? null : Number(row.buyer_price),
      counterPrice: row.counter_price == null ? null : Number(row.counter_price),
      reason: row.reason,
      outcome: row.outcome,
      createdAt: row.created_at,
    })),
  };
}

/** Add or change one rule. Rules are created disabled; the same POST turns one on. */
async function configure(db, owner, { sku, acceptPrice, enabled = false } = {}) {
  const key = String(sku || "").trim();
  if (!/^[A-Za-z0-9._-]{1,80}$/.test(key)) throw Error("Choose a real store SKU.");
  const price = round2(Number(acceptPrice));
  if (!validAcceptPrice(price)) throw Error("The accept price must be a positive amount.");
  const { error } = await db.from("offer_rules").upsert(
    {
      tenant_id: owner,
      sku: key,
      accept_price: price,
      enabled: enabled === true,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "tenant_id,sku" },
  );
  if (error) throw Error("The rule could not be saved.");
  return { sku: key, acceptPrice: price, enabled: enabled === true };
}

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

async function logAction(db, owner, row) {
  const { error } = await db.from("offer_actions").insert({ tenant_id: owner, ...row });
  if (error) throw Error("The action log could not be written.");
}

/**
 * One check: answer every pending offer covered by an enabled rule. Repeats of
 * an offer already acted on at the same price are skipped; failed eBay calls
 * are logged as failed so the offer can be answered by hand in Seller Hub.
 */
async function runCheck(
  db,
  owner,
  { token, request = fetch, env = process.env, now = Date.now(), dryRun = false } = {},
) {
  const marginPct = await readMargin(db, owner);
  if (!validMargin(marginPct)) {
    return {
      status: "done",
      detail:
        "Best Offer rules are off until you set a minimum margin in Pricing & relists. No offers were answered.",
    };
  }
  const { data: rules, error } = await db
    .from("offer_rules")
    .select("sku,accept_price,enabled")
    .eq("tenant_id", owner);
  if (error) throw Error("Offer rule storage unavailable");
  const enabled = (rules || []).filter((rule) => rule.enabled === true);
  if (!enabled.length) {
    return { status: "done", detail: "No Best Offer rules are turned on, so nothing was answered." };
  }
  const ruleBySku = new Map(enabled.map((rule) => [rule.sku, rule]));
  const rows = await loadRows(db, owner);
  const targets = new Map();
  for (const { p, live } of rows.values()) {
    if (!ruleBySku.has(p.sku)) continue;
    for (const l of live) {
      if (l.marketplace === "ebay" && /^\d{6,20}$/.test(String(l.listing_id || ""))) {
        targets.set(String(l.listing_id), { p, l, acceptPrice: Number(ruleBySku.get(p.sku).accept_price) });
      }
    }
  }
  if (!targets.size) {
    return {
      status: "done",
      detail: `${enabled.length} rule${enabled.length === 1 ? "" : "s"} on, but none of those items has a live eBay listing right now. Nothing was answered.`,
    };
  }
  let offers;
  try {
    offers = await fetchOpenBestOffers({ token, itemIds: [...targets.keys()], fetchImpl: request, env });
  } catch (error) {
    return {
      status: "done",
      detail: `Pending offers could not be read (${String(error?.message || error).slice(0, 80)}). Nothing was answered; reconnect eBay if this keeps happening.`,
    };
  }
  const acted = new Set();
  try {
    const { data: prior } = await db
      .from("offer_actions")
      .select("offer_id,buyer_price,outcome")
      .eq("tenant_id", owner)
      .eq("outcome", "done");
    for (const row of prior || []) acted.add(`${row.offer_id}|${Number(row.buyer_price)}`);
  } catch {
    /* An unreadable log must not stop the run; the row insert below will fail loudly instead. */
  }
  let performed = 0;
  let failed = 0;
  const would = { accept: 0, counter: 0, decline: 0 };
  for (const offer of offers) {
    const target = targets.get(String(offer.itemId));
    if (!target || offer.status !== "Pending") continue;
    const key = `${offer.bestOfferId}|${Number(offer.price)}`;
    if (acted.has(key)) continue;
    const floor = floorPrice(target.p, target.l, marginPct);
    const decision = decideOffer({ buyerPrice: offer.price, acceptPrice: target.acceptPrice, floor });
    if (decision.action === "skip") {
      if (!dryRun)
        await logAction(db, owner, {
          offer_id: offer.bestOfferId,
          listing_id: String(offer.itemId),
          sku: target.p.sku,
          action: "skip",
          buyer_price: round2(Number(offer.price)),
          counter_price: null,
          reason: decision.reason,
          outcome: "done",
        });
      acted.add(key);
      continue;
    }
    let outcome = "done";
    let detailNote = "";
    if (dryRun) {
      // Dry run: decide only. No eBay call, no log row, no side effect of any
      // kind — the run says what it WOULD have done.
      would[decision.action] = (would[decision.action] || 0) + 1;
      acted.add(key);
      continue;
    }
    try {
      const result = await respondToBestOffer({
        token,
        offer,
        action: decision.action,
        counterPrice: decision.counterPrice,
        fetchImpl: request,
        env,
      });
      if (!result.success) {
        outcome = "failed";
        detailNote = `eBay answered ${result.ack}`;
      }
    } catch (error) {
      outcome = "failed";
      detailNote = String(error?.message || error).slice(0, 160);
    }
    if (outcome === "done") performed += 1;
    else failed += 1;
    await logAction(db, owner, {
      offer_id: offer.bestOfferId,
      listing_id: String(offer.itemId),
      sku: target.p.sku,
      action: decision.action,
      buyer_price: round2(Number(offer.price)),
      counter_price: decision.counterPrice,
      reason:
        decision.reason +
        (detailNote ? ` ${detailNote}; the offer can still be answered in Seller Hub.` : ""),
      outcome,
    });
    acted.add(key);
  }
  const drySummary = dryRun
    ? ` Dry run — would have accepted ${would.accept || 0}, countered ${would.counter || 0}, declined ${would.decline || 0}; nothing was sent and nothing was logged.`
    : "";
  return {
    status: "done",
    detail:
      `${offers.length} pending offer${offers.length === 1 ? "" : "s"} checked across ${targets.size} rule-covered listing${targets.size === 1 ? "" : "s"}; ` +
      `${performed} action${performed === 1 ? "" : "s"} taken, ${failed} failed. Every action is logged with its reason.` +
      (marginPct ? ` Floor at ${marginPct}% margin.` : "") +
      drySummary,
    performed,
    failed,
  };
}

module.exports = { configure, decideOffer, readMargin, runCheck, snapshot, validAcceptPrice };
