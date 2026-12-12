"use strict";
const { inventory, leakScan, crossGaps } = require("./listingHealth");
const { publicPhoto } = require("../listedSocialDrafts");
const DAY = 86400000;
async function pages(query) {
  const rows = [];
  for (;;) {
    const { data, error } = await query().range(rows.length, rows.length + 499);
    if (error) throw Error("Listing health data unavailable. Check the listing health migration.");
    rows.push(...data);
    if (data.length < 500) return rows;
  }
}
async function loadRows(db, owner, sku) {
  const select = (table) => db.from(table).select("*").eq("tenant_id", owner);
  const products = await pages(() => {
    const q = select("products").order("id");
    return sku ? q.eq("sku", sku) : q.in("status", ["active", "ended"]);
  });
  if (!products.length) return new Map();
  const related = (table) =>
    pages(() => {
      const q = select(table)
        .order("product_id")
        .order("marketplace")
        .order(table === "marketplace_listings" ? "id" : "run_date");
      return sku ? q.eq("product_id", products[0].id) : q;
    });
  const [listings, posts] = await Promise.all([
    related("marketplace_listings"),
    related("morning_listing_posts"),
  ]);
  return inventory(products, listings, posts);
}
// eBay returns only measured rows. A missing result or incomplete range is
// unknown, not evidence of zero traffic. Keep separate from sales history.
async function loadTraffic(rows, owner, now = Date.now(), request = fetch, connector) {
  const day = new Date(now).setUTCHours(0, 0, 0, 0);
  const date = (t) => new Date(t).toISOString().slice(0, 10).replaceAll("-", "");
  const start = date(day - 30 * DAY),
    end = date(day - DAY);
  const listings = [...rows.values()]
    .flatMap((row) => row.live)
    .filter(
      (l) =>
        l.marketplace === "ebay" &&
        /^\d+$/.test(l.listing_id) &&
        Date.parse(l.posted_at || l.created_at) <= day - 30 * DAY,
    );
  if (!listings.length) return;
  const { EbayConnector } = require("../channels/apiConnectors");
  const api = connector || new EbayConnector();
  const token = await api._getAccessToken(owner, true);
  const signal = AbortSignal.timeout(25000);
  for (let i = 0; i < listings.length; i += 100) {
    const batch = listings.slice(i, i + 100);
    const query = new URLSearchParams({
      dimension: "LISTING",
      metric: "LISTING_VIEWS_TOTAL",
      filter: `marketplace_ids={EBAY_US},date_range=[${start}..${end}],listing_ids={${batch.map((l) => l.listing_id).join("|")}}`,
    });
    const res = await request(`${EbayConnector.apiBase()}/sell/analytics/v1/traffic_report?${query}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal,
    });
    if (!res.ok) throw Error("Traffic report unavailable");
    const data = await res.json();
    if (data.startDate !== start || data.endDate !== end) continue;
    for (const record of data.records || []) {
      const listing = batch.find((l) => String(l.listing_id) === record.dimensionValues?.[0]?.value);
      const metric = record.metricValues?.[0];
      if (listing && metric?.applicable !== false && /^\d+$/.test(String(metric?.value))) {
        listing.views_30d = Number(metric.value);
        listing.views_as_of = new Date(day).toISOString();
      }
    }
  }
}
async function review(db, owner) {
  const rows = await loadRows(db, owner);
  let warning = "";
  try {
    await loadTraffic(rows, owner);
  } catch {
    warning = " Live eBay traffic unavailable. Check Analytics access.";
  }
  const scan = leakScan(rows);
  scan.detail += warning;
  return { rows, ...scan };
}
function draftFor(p, platform, buildDrafts) {
  const template = buildDrafts({
    title: p.title,
    description: p.description || p.title,
    category: p.category || "",
    condition: p.condition || "",
    brand: p.brand || "",
  }).find((d) => d.platform === (platform === "tiktok-shop" ? "tiktok" : platform));
  const quantity = Number(p.quantity) - Number(p.reserved_quantity || 0);
  const manual =
    {
      whatnot: "Choose a Whatnot category and shipping profile.",
      "tiktok-shop": "Choose the TikTok Shop leaf category.",
      etsy: "Verify Etsy eligibility, taxonomy and shipping.",
      mercari: "Complete the listing in Mercari.",
      poshmark: "Check brand, category and size in Poshmark.",
      amazon: "Verify the catalog match and brand in Seller Central.",
      depop: "Confirm sizing and condition in Depop.",
    }[platform] || (!p.cost && p.cost !== 0 ? "Verify the missing cost first." : null);
  return {
    manual,
    sku: p.sku,
    title: template?.title || p.title,
    description: p.description || p.title,
    condition: p.condition || "",
    price: Number(p.price),
    quantity,
    image: publicPhoto(p),
    updatedAt: p.updated_at,
  };
}
async function proposeGaps(scan, orders, date, buildDrafts, propose) {
  const approvals = [];
  for (const { product, platform, reason } of crossGaps(scan.rows, orders, scan.unsafe)) {
    const draft = draftFor(product, platform, buildDrafts);
    const action = draft.manual
      ? { type: "post_listing", sku: product.sku, platforms: [platform] }
      : await propose(product, platform);
    if (!action) continue;
    const summary = `${reason} ${draft.manual ? draft.manual + " Approval saves a draft only." : "Approval posts live on " + platform + "."}`;
    approvals.push({
      type: "post_listing",
      sku: product.sku,
      title: `${platform} · ${product.sku}`,
      summary,
      draft,
      action: { ...action, summary, source: "cross_gap", runDate: date },
    });
  }
  return {
    detail: `${approvals.length} missing-channel drafts based on channel fit or recent category sales. Nothing posted.`,
    approvals,
  };
}
// Only the durable report supplies the approved draft. Reject changed stock,
// an intervening listing or a replay, even across two open browser tabs.
async function confirmGap(db, owner, action, buildDrafts, publish, today) {
  const platform = action.platforms?.[0];
  if (action.runDate !== today || action.platforms?.length !== 1) return null;
  const { data, error } = await db
    .from("morning_run_reports")
    .select("report")
    .eq("tenant_id", owner)
    .eq("run_date", today)
    .single();
  if (error) throw Error("Report unavailable");
  const stored = data.report.approvals.find(
    (a) =>
      a.step === "cross_post" &&
      a.action?.source === "cross_gap" &&
      a.sku === action.sku &&
      a.action.platforms[0] === platform,
  );
  if (!stored) return null;
  const row = [...(await loadRows(db, owner, action.sku)).values()][0];
  if (
    !row ||
    row.p.status !== "active" ||
    !row.live.length ||
    row.ended.has(platform) ||
    row.blocked.has(platform)
  )
    return null;
  const fresh = leakScan(new Map([[row.p.id, row]]));
  if (fresh.unsafe.has(row.p.sku)) return null;
  const draft = draftFor(row.p, platform, buildDrafts);
  if (!require("node:util").isDeepStrictEqual(draft, stored.draft)) return null;
  const key = { tenant_id: owner, product_id: row.p.id, marketplace: platform, run_date: today };
  const claim = await db
    .from("morning_listing_posts")
    .insert({ ...key, draft, state: draft.manual ? "draft" : "posting" });
  if (claim.error) return null;
  if (draft.manual) return { savedDraft: true };
  const result = await publish(
    { ...row.p, title: draft.title, description: draft.description, quantity: draft.quantity },
    platform,
  );
  const saved = await db
    .from("morning_listing_posts")
    .update({ state: result?.success ? "published" : "review", listing_id: result?.listingId || null })
    .match(key);
  if (saved.error || !result?.success) throw Error("Check the channel before retrying");
  return result;
}
module.exports = { pages, loadRows, loadTraffic, review, draftFor, proposeGaps, confirmGap };
