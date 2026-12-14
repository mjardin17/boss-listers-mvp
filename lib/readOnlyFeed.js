// lib/readOnlyFeed.js
// The read-only feed an outside screen (Shelfline in Google AI Studio) shows: every selling site,
// stock and recent orders. Guarded by its own key, READ_FEED_KEY, sent as the X-Read-Key header.
// That key can only read; it cannot list, post, end or change anything. No buyer names, emails or
// addresses are included.
const crypto = require("crypto");
const { platformSoldAt } = require("./orderDates");

const sha256 = (v) => crypto.createHash("sha256").update(String(v)).digest();

/** @returns {{ ok: true } | { ok: false, status: number, error: string }} */
function checkKey(headers, env, envName, header) {
  const expected = String(env[envName] || "").trim();
  if (expected.length < 32)
    return {
      ok: false,
      status: 503,
      error: `This feed is off: set ${envName} (32+ characters) in Boss Listers`,
    };
  const raw = headers && headers[header.toLowerCase()];
  const given = Array.isArray(raw) ? raw[0] : raw;
  if (!given) return { ok: false, status: 401, error: `Missing ${header} header` };
  if (!crypto.timingSafeEqual(sha256(given), sha256(expected)))
    return { ok: false, status: 401, error: `Wrong ${header}` };
  return { ok: true };
}
const checkReadKey = (headers, env = process.env) => checkKey(headers, env, "READ_FEED_KEY", "X-Read-Key");
/** The edit key can edit items or decide stored Ads proposals. It is separate from the read key. */
const checkEditKey = (headers, env = process.env) => checkKey(headers, env, "EDIT_FEED_KEY", "X-Edit-Key");

/** Only a title change or one photo. Anything else is refused. */
function editRequest(body) {
  const b = body && typeof body === "object" ? body : {};
  if (b.action === "title") {
    if (typeof b.title !== "string") return { ok: false, error: "Send the new title" };
    return { ok: true, request: { action: "update", sku: b.sku, fields: { title: b.title } } };
  }
  if (b.action === "photo")
    return {
      ok: true,
      request: { action: "photo", sku: b.sku, photo: b.photo, replace: b.replace === true },
    };
  return { ok: false, error: "Only title and photo changes are allowed here" };
}

/** Stock item with only what a screen needs. */
function stockItem(p, stage) {
  return {
    sku: p.sku,
    title: p.title || "",
    stage,
    quantity: Number(p.quantity) || 0,
    price: Number(p.price) > 0 ? Number(p.price) : null,
    condition: p.condition || "",
    image: /^https:\/\//.test(String(p.image_url || "")) ? p.image_url : null,
    ebayListingId: p.ebay_listing_id || null,
    updatedAt: p.updated_at || null,
  };
}

/** Order without buyer details. */
const MORNING_STEP_TITLES = {
  inventory_sync: "Inventory sync",
  relist_price_drop: "Smart repricing and relists",
  ebay_finances: "eBay fees and label costs",
  true_profit: "True profit",
  weekly_profit: "Weekly profit",
  profit_leaks: "Profit leak finder",
  cross_post: "Cross-list gaps",
  new_listing_content: "New-listing social drafts",
  buyer_replies: "Buyer reply drafts",
  postorder_watch: "Returns, cases and feedback",
  shipping_saver: "Shipping saver",
  bundle_offers: "Bundle offers",
  repeat_buyers: "Repeat-buyer drafts",
  sourcing_finder: "Sourcing Finder",
  connection_keeper: "Connection Keeper",
  ads: "Ads",
  morning_message: "Morning message",
};
const MORNING_APPROVAL_TITLES = {
  repricing: "Review price changes and relists",
  below_cost: "Review below-cost listings",
  duplicate_listing: "Review possible duplicate listings",
  stale_listing: "Review listings with no views",
  set_price: "Review a price change",
  post_listing: "Review a cross-post",
  buyer_replies: "Review buyer reply drafts",
  shipping_saver: "Review shipping label plans",
  bundle_offers: "Review bundle offers",
  postorder: "Review returns, cases and feedback",
  repeat_buyer_draft: "Review a repeat-buyer draft",
  connection: "Review account connections",
  sale_match: "Confirm sale matches",
  ads_decision: "Review paid ads",
  sourcing_review: "Review sourcing candidates",
};
function localDateKey(now = new Date(), timezone = "America/New_York") {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}
function buddyLiveHref(env = process.env) {
  const base = String(env.APP_URL || env.NEXT_PUBLIC_APP_URL || "").trim();
  try {
    const url = new URL(base);
    if ((url.protocol === "https:" || url.hostname === "localhost") && url.hostname)
      return new URL("/buddy-live", url.origin).toString();
  } catch {
    /* Relative route is a safe fallback when the app URL is not configured. */
  }
  return "/buddy-live";
}
/** Status-only Shelfline shape; deliberately never forwards report details, action payloads, or buyer data. */
function morningRunSummary(row, env = process.env) {
  if (!row) return null;
  const href = buddyLiveHref(env);
  const steps = Array.isArray(row.report?.steps) ? row.report.steps : [];
  const titles = (status) =>
    steps
      .filter((step) => step?.status === status && MORNING_STEP_TITLES[step.id])
      .map((step) => ({ title: MORNING_STEP_TITLES[step.id], href }));
  const seen = new Set();
  const needsMe = [];
  for (const approval of Array.isArray(row.report?.approvals) ? row.report.approvals : []) {
    const title = MORNING_APPROVAL_TITLES[approval?.type] || "Review a Buddy Live item";
    if (seen.has(title)) continue;
    seen.add(title);
    needsMe.push({ title, href });
  }
  const failed = titles("failed");
  if (!steps.length && ["failed", "completed_with_failures"].includes(row.status))
    failed.push({ title: "Morning Run did not finish", href });
  const allowedStatuses = new Set(["running", "completed", "completed_with_failures", "failed"]);
  return {
    date: String(row.run_date || "").slice(0, 10),
    status: allowedStatuses.has(row.status) ? row.status : "unknown",
    done: titles("done"),
    failed,
    needsMe,
  };
}

function orderRow(o) {
  return {
    id: o.id,
    site: o.marketplace || "",
    siteOrderId: o.marketplace_order_id || "",
    status: o.order_status || "",
    total: Number(o.total_amount ?? o.order_total ?? o.total_price ?? o.total) || null,
    currency: o.currency || "USD",
    items: (o.order_items || []).map((i) => ({
      sku: i.sku || "",
      title: i.title || i.item_title || "",
      quantity: Number(i.quantity) || 0,
    })),
    soldAt: o.sold_at || null,
    // Shelfline keys off createdAt; for this feed that means platform sale time,
    // never the database receipt/ingestion timestamp.
    createdAt: o.sold_at || null,
    // True profit for this sale, when the overview attached it (only stored orders have it).
    ...(o.profit ? { profit: o.profit } : {}),
  };
}

/** A public-safe eBay sale normalized to the same date contract as stored orders. */
function ebaySaleRow(order) {
  const soldAt = platformSoldAt("ebay", order);
  return {
    id: `ebay:${order.orderId}`,
    site: "ebay",
    siteOrderId: String(order.orderId || ""),
    status: order.status || "",
    total: Number(order.total) || null,
    currency: order.currency || "USD",
    items:
      Array.isArray(order.lineItems) && order.lineItems.length
        ? order.lineItems.map((line) => ({
            sku: line.sku || "",
            title: line.title || "",
            quantity: Number(line.quantity) || 1,
          }))
        : (order.items || []).map((title) => ({ sku: "", title: String(title || ""), quantity: 1 })),
    soldAt,
    createdAt: soldAt,
  };
}

/** Convert a stored event only when its payload contains an actual platform date. */
function marketplaceEventSaleRow(event) {
  const market = String(event.marketplace || "").toLowerCase();
  const payload = event.payload || {};
  const soldAt = platformSoldAt(market, payload);
  if (!soldAt) return null; // event.created_at is receipt time, not proof of sale time
  const body = payload.order || payload.data?.order || payload.data || payload;
  const id = String(body.orderId || body.order_id || body.id || event.event_key || "");
  if (!id) return null;
  const lines = Array.isArray(body.lineItems)
    ? body.lineItems
    : Array.isArray(body.line_items)
      ? body.line_items
      : [];
  const items = lines.length
    ? lines.map((line) => ({
        sku: line.sku || line.seller_sku || "",
        title: line.title || line.name || "",
        quantity: Number(line.quantity) || 1,
      }))
    : [{ sku: event.sku || "", title: body.title || "", quantity: Number(event.quantity) || 1 }];
  return {
    id: `${market}:${id}`,
    site: market,
    siteOrderId: id,
    status: "sale",
    total: Number(body.total_price ?? body.totalPrice ?? body.pricingSummary?.total?.value ?? 0) || null,
    currency: body.currency || body.pricingSummary?.total?.currency || "USD",
    items,
    soldAt,
    createdAt: soldAt,
  };
}

/**
 * Combine canonical database orders with live platform sales and dated event
 * payloads. A matching marketplace/order id is only emitted once.
 */
function mergeFeedOrders(storedOrders, storefronts, events = []) {
  if (!Array.isArray(storedOrders)) return storedOrders;
  const rows = storedOrders.map(orderRow);
  const seen = new Set(rows.map((row) => `${row.site.toLowerCase()}|${row.siteOrderId}`));
  const liveEbay = storefronts?.ebay?.sold?.orders;
  for (const order of Array.isArray(liveEbay) ? liveEbay : []) {
    const key = `ebay|${String(order.orderId || "")}`;
    if (!order.orderId || seen.has(key)) continue;
    seen.add(key);
    rows.push(ebaySaleRow(order));
  }
  for (const event of Array.isArray(events) ? events : []) {
    const sale = marketplaceEventSaleRow(event);
    if (!sale) continue;
    const key = `${sale.site.toLowerCase()}|${sale.siteOrderId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push(sale);
  }
  return rows.sort((a, b) => (Date.parse(b.soldAt || "") || 0) - (Date.parse(a.soldAt || "") || 0));
}

/**
 * Everything a Shelfline copy needs to work with ONE key (the feed key):
 * the app origin to build links, the decision endpoints, and the header
 * names. Values are configuration only — never a secret, never a token.
 */
function shelflineConfig(env = process.env) {
  const base = String(env.APP_URL || env.NEXT_PUBLIC_APP_URL || "").trim();
  let appUrl = null;
  try {
    const url = new URL(base);
    if ((url.protocol === "https:" || url.hostname === "localhost") && url.hostname) appUrl = url.origin;
  } catch {
    /* Relative routes remain valid for a Shelfline copy without an app URL. */
  }
  return {
    appUrl,
    buddyLiveUrl: buddyLiveHref(env),
    timezone: env.MORNING_RUN_TIMEZONE || "America/New_York",
    auth: {
      readHeader: "X-Read-Key",
      readPurpose: "One key reads this feed; nothing else is needed to display it.",
      decisionHeader: "X-Edit-Key",
      decisionNote:
        "Decision POSTs need the separate edit key. A copy that shares one key for both is refused (503).",
    },
    endpoints: {
      overview: "/api/empire/overview",
      decisions: [
        "/api/empire/shipping/approve",
        "/api/empire/shipping/decline",
        "/api/empire/bundles/approve",
        "/api/empire/bundles/decline",
        "/api/empire/repricing/approve",
        "/api/empire/repricing/decline",
        "/api/empire/messages/send",
        "/api/empire/messages/discard",
      ],
    },
    privacy: "No buyer names, emails, addresses or platform secrets appear in this feed.",
  };
}

module.exports = {
  checkReadKey,
  checkEditKey,
  editRequest,
  stockItem,
  orderRow,
  ebaySaleRow,
  marketplaceEventSaleRow,
  mergeFeedOrders,
  localDateKey,
  buddyLiveHref,
  morningRunSummary,
  shelflineConfig,
};
