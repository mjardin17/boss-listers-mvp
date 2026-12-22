"use strict";
const { createClient } = require("@supabase/supabase-js");
const { pages, loadRows } = require("./listingReview");
const { validMargin, signals, priceProposal, refreshTitle } = require("./repricing");
const { coversMargin, economics, floorPrice } = require("./listingHealth");
const { ownSales } = require("../ownSoldHistory");
const { localDateKey, buddyLiveHref } = require("../readOnlyFeed");
const key = (p, l) => l.id || `${l.marketplace}:${l.listing_id || p.id}`;
function plan(rows, history, marginPct, now = Date.now()) {
  const proposals = [];
  let checked = 0,
    missing = 0;
  for (const { p, live, ended, blocked } of rows.values()) {
    const h = history(p);
    for (const l of live) {
      checked++;
      const floor = validMargin(marginPct) ? floorPrice(p, l, marginPct) : null;
      if (floor == null) {
        missing++;
        continue;
      }
      const q = priceProposal(p, l, h, marginPct, now, floor);
      if (q)
        proposals.push({
          ...q,
          kind: "price",
          manual: q.manual || !p.published || q.from !== Number(p.price),
        });
    }
    for (const [platform, l] of ended) {
      if (blocked.has(platform)) continue;
      const refreshed = refreshTitle(p, h.titles);
      const floor = validMargin(marginPct) ? floorPrice(p, l, marginPct) : null;
      const target = Math.max(floor, Number(p.price));
      const to =
        floor != null && target > 0 && coversMargin(p, economics(p, l, target), marginPct) ? target : null;
      const quantity = Number(p.quantity) - Number(p.reserved_quantity || 0);
      proposals.push({
        kind: "relist",
        manual: true,
        sku: p.sku,
        key: key(p, l),
        listingId: l.listing_id || null,
        platform,
        updatedAt: p.updated_at,
        version: p.sync_version,
        title: p.title,
        newTitle: refreshed.title,
        quantity,
        marginPct,
        floor,
        to,
        reason: `${platform} listing ${l.status}; ${quantity} available. ${refreshed.matched ? "Title uses matched sold wording" : "No matching sold title; using catalog details"}. ${to ? `Relist at $${to.toFixed(2)} or more (floor $${floor.toFixed(2)}).` : "Title only; check cost and set a margin before listing."}`,
      });
    }
  }
  return { proposals, checked, missing };
}
function fresh(row, q, margin) {
  if (!row || row.p.sync_version !== q.version || row.p.updated_at !== q.updatedAt || q.marginPct !== margin)
    return false;
  const { p, live, ended, blocked } = row;
  const l = q.kind === "relist" ? ended.get(q.platform) : live.find((x) => key(p, x) === q.key);
  if (!l || l.marketplace !== q.platform || key(p, l) !== q.key || (l.listing_id || null) !== q.listingId)
    return false;
  if (q.kind === "relist") {
    if (blocked.has(q.platform) || q.quantity !== Number(p.quantity) - Number(p.reserved_quantity || 0))
      return false;
    if (q.to == null) return q.manual;
  } else if (economics(p, l)?.price !== q.from) return false;
  const floor = floorPrice(p, l, margin),
    after = economics(p, l, q.to);
  return validMargin(margin) && floor != null && q.to >= floor && coversMargin(p, after, margin);
}
async function result(query) {
  const { data, error } = await query;
  if (error) throw Error("Pricing storage unavailable");
  return data;
}
function pricing(
  owner = process.env.PLATFORM_OWNER_TENANT_ID,
  db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY),
  date = localDateKey(new Date(), process.env.MORNING_RUN_TIMEZONE || "America/New_York"),
) {
  if (!owner || owner !== process.env.PLATFORM_OWNER_TENANT_ID) throw Error("Missing owner");
  const read = () => db.from("pricing_proposals").select("id,state,proposal,run_date").eq("tenant_id", owner);
  async function margin() {
    const row = await result(
      db.from("pricing_settings").select("margin_pct").eq("tenant_id", owner).maybeSingle(),
    );
    return row ? Number(row.margin_pct) : null;
  }
  async function configure(n) {
    if (!validMargin(n)) throw Error("Invalid percentage");
    await result(db.from("pricing_settings").upsert({ tenant_id: owner, margin_pct: n }));
  }
  async function snapshot() {
    const rows = await pages(() => read().eq("run_date", date).order("id"));
    return {
      date,
      marginPct: await margin(),
      href: buddyLiveHref(),
      items: rows.map(({ id, state, proposal: { key, updatedAt, version, ...fields } }) => ({
        id,
        state,
        ...fields,
      })),
    };
  }
  async function review(rows, orders, sources, skipEbay) {
    const pct = await margin();
    let unavailable = skipEbay;
    const ebay = skipEbay
      ? []
      : await ownSales(owner).catch(() => {
          unavailable = true;
          return [];
        });
    const { proposals, checked, missing } = plan(rows, signals({ orders, ebay, sources }), pct);
    for (let i = 0; i < proposals.length; i += 250)
      await result(
        db.from("pricing_proposals").upsert(
          proposals
            .slice(i, i + 250)
            .map((proposal) => ({ tenant_id: owner, run_date: date, listing_key: proposal.key, proposal })),
          { onConflict: "tenant_id,run_date,listing_key", ignoreDuplicates: true },
        ),
      );
    const relists = proposals.filter((q) => q.kind === "relist").length;
    return {
      detail: `${checked} live listings checked. ${missing} without a usable cost or margin floor. ${proposals.length - relists} price changes and ${relists} relists for approval.${pct == null ? " Set your minimum margin in Buddy Live." : ""}${unavailable ? " eBay SoldList unavailable or skipped." : ""}`,
      approvals: proposals.length
        ? [
            {
              type: "repricing",
              title: "Pricing and relists",
              summary: `Review ${proposals.length} proposals. Nothing changed.`,
              href: "/buddy-live#repricing",
            },
          ]
        : [],
    };
  }
  async function decide(id, decision) {
    if (typeof id !== "string" || !["approve", "decline"].includes(decision)) throw Error("Invalid decision");
    if (decision === "approve") {
      const { proposal: q } = await result(
        read().eq("run_date", date).eq("id", id).eq("state", "pending").single(),
      );
      const rows = await loadRows(db, owner, q.sku);
      if (!fresh(rows.values().next().value, q, await margin())) throw Error("Review changed listing");
    }
    return {
      state: await result(
        db.rpc("decide_price", { t: owner, d: date, proposal_id: id, approve: decision === "approve" }),
      ),
    };
  }
  return { configure, snapshot, review, decide };
}
module.exports = { plan, fresh, pricing };
