// GET /api/empire/overview: one read-only snapshot of every selling site, stock and recent orders,
// for an outside screen (Shelfline). Needs X-Read-Key (READ_FEED_KEY). Reads only; changes nothing.
const { createClient } = require("@supabase/supabase-js");
const { readAllStorefronts, loadEnvLocal } = require("../../../lib/storefrontsAll");
const {
  checkReadKey,
  stockItem,
  mergeFeedOrders,
  localDateKey,
  morningRunSummary,
  shelflineConfig,
} = require("../../../lib/readOnlyFeed");
const { collectNeedsJosh } = require("../../../lib/buddy/needsJosh");
const { loadTrueProfit, feedProfit, groupByWeek, orderKey } = require("../../../lib/trueProfit");
const { listStock } = require("../../../lib/supabaseInventory");
const { STAGES, stockStage, summarize } = require("../../../lib/stockList");
const { digitalSkus: DIGITAL_SKUS = [] } = require("../../../config/inventory-sync.json");

const ORDER_LIMIT = 25;

async function readOrders(tenantId) {
  const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
  const { data, error } = await supabase
    .from("orders")
    .select("*, order_items(*)")
    .eq("tenant_id", tenantId)
    .order("sold_at", { ascending: false, nullsFirst: false })
    .order("created_at", { ascending: false })
    .range(0, ORDER_LIMIT - 1);
  if (error) throw new Error(error.message);
  return data || [];
}

async function readConnections() {
  const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
  const { data, error } = await db
    .from("connection_keeper_status")
    .select("id,status,checked_at")
    .order("id");
  if (error) throw error;
  return require("../../../lib/connectionKeeperAlerts").connectionSummary(data || []);
}

async function readMorningRun(tenantId) {
  try {
    const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
    const today = localDateKey(new Date(), process.env.MORNING_RUN_TIMEZONE || "America/New_York");
    const { data, error } = await supabase
      .from("morning_run_reports")
      .select("run_date,status,report")
      .eq("tenant_id", tenantId)
      .eq("run_date", today)
      .maybeSingle();
    if (error) throw error;
    return morningRunSummary(data, process.env);
  } catch {
    // Optional status card. Do not let missing migrations/storage break the read-only inventory feed.
    return null;
  }
}

async function readMarketplaceEvents(tenantId) {
  const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
  const { data, error } = await supabase
    .from("marketplace_events")
    .select("event_key,marketplace,event_type,sku,quantity,payload,created_at")
    .eq("tenant_id", tenantId)
    .eq("event_type", "sale")
    .order("created_at", { ascending: false })
    .limit(500);
  if (error) throw new Error(error.message);
  return data || [];
}

const settle = (p, label) =>
  p.catch((err) => {
    console.error(`[empire/overview] ${label}:`, err.message);
    return { error: `${label} could not be read right now` };
  });

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  loadEnvLocal();
  const check = checkReadKey(req.headers || {});
  if (!check.ok) return res.status(check.status).json({ ok: false, error: check.error });
  const tenantId = process.env.PLATFORM_OWNER_TENANT_ID;
  if (!tenantId) return res.status(503).json({ ok: false, error: "Owner tenant is not set in Boss Listers" });

  const today = localDateKey(new Date(), process.env.MORNING_RUN_TIMEZONE || "America/New_York");
  const [
    storefronts,
    products,
    orders,
    events,
    morningRun,
    connections,
    ads,
    repricing,
    shipping,
    bundles,
    messages,
    issues,
    needsJosh,
    trueProfit,
  ] = await Promise.all([
    settle(readAllStorefronts(), "Storefronts"),
    settle(listStock(tenantId), "Stock"),
    settle(readOrders(tenantId), "Orders"),
    settle(readMarketplaceEvents(tenantId), "Marketplace sales events"),
    readMorningRun(tenantId),
    settle(readConnections(), "Connections"),
    settle(
      Promise.resolve().then(
        async () => (await require("../../../lib/ads/service").service(tenantId).snapshot()).feed,
      ),
      "Ads",
    ),
    settle(
      Promise.resolve().then(() => require("../../../lib/buddy/pricingReview").pricing(tenantId).snapshot()),
      "Repricing",
    ),
    settle(
      Promise.resolve().then(async () => {
        const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
        return require("../../../lib/buddy/shippingSaver").snapshot(db, tenantId, today);
      }),
      "Shipping saver",
    ),
    settle(
      Promise.resolve().then(async () => {
        const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
        return require("../../../lib/buddy/bundleOffers").snapshot(db, tenantId, today);
      }),
      "Bundle offers",
    ),
    settle(
      Promise.resolve().then(async () => {
        const { loadMessagesFeed, projectForFeed } = require("../../../lib/assistant/messagesFeed");
        const feed = await loadMessagesFeed();
        // The Shelfline feed carries no buyer names, emails or addresses.
        return { total: feed.total, items: projectForFeed(feed.items) };
      }),
      "Messages",
    ),
    settle(
      Promise.resolve().then(async () => {
        const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
        return require("../../../lib/buddy/postOrderWatch").snapshot(db, tenantId);
      }),
      "Post-order issues",
    ),
    settle(
      Promise.resolve().then(async () => {
        const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
        return collectNeedsJosh({ db });
      }),
      "Needs-you list",
    ),
    settle(
      Promise.resolve().then(async () => {
        const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
        return loadTrueProfit(db, tenantId, { now: Date.now() });
      }),
      "True profit",
    ),
  ]);
  // eBay offers carry only a SKU: add the title and photo from the stock list so a screen can show them.
  if (Array.isArray(products) && storefronts && storefronts.ebay && Array.isArray(storefronts.ebay.active)) {
    const bySku = new Map(products.map((p) => [p.sku, p]));
    const named = (o) => {
      const p = bySku.get(o.sku);
      return {
        ...o,
        title: o.title || (p && p.title) || o.sku,
        image: o.image || (p ? stockItem(p, "").image : null),
      };
    };
    storefronts.ebay = {
      ...storefronts.ebay,
      active: storefronts.ebay.active.map(named),
      drafts: (storefronts.ebay.drafts || []).map(named),
    };
  }
  const stock = Array.isArray(products)
    ? {
        stages: STAGES,
        summary: summarize(products, { digitalSkus: DIGITAL_SKUS }),
        items: products.map((p) => stockItem(p, stockStage(p))),
      }
    : products;
  // Attach each stored sale's true profit (cached Finances fees, label costs, item cost).
  const profitByKey = trueProfit && trueProfit.byKey ? trueProfit.byKey : null;
  const withProfit =
    Array.isArray(orders) && profitByKey
      ? orders.map((o) => {
          const r = profitByKey.get(orderKey(o.marketplace, o.marketplace_order_id || o.id));
          return r ? { ...o, profit: feedProfit(r) } : o;
        })
      : orders;
  const sales = mergeFeedOrders(withProfit, storefronts, events);
  const trueProfitFeed =
    trueProfit && trueProfit.rows
      ? {
          financeStatus: trueProfit.financeStatus,
          financeDetail: trueProfit.financeDetail,
          weeks: groupByWeek(trueProfit.rows, process.env.MORNING_RUN_TIMEZONE || "America/New_York").slice(0, 8),
        }
      : trueProfit;
  res.setHeader("Cache-Control", "no-store");
  return res.status(200).json({
    ok: true,
    readAt: new Date().toISOString(),
    storefronts,
    stock,
    orders: sales,
    sales,
    morningRun,
    connections,
    ads,
    repricing,
    shipping,
    bundles,
    messages,
    issues,
    // The one "what still needs Josh" list: keys, reconnects, settings.
    needsJosh,
    // True profit per week (fees, label costs, buyer-paid shipping, item cost) from cached data.
    trueProfit: trueProfitFeed,
    // Everything a Shelfline copy needs with just the feed key; no secrets.
    shelfline: shelflineConfig(process.env),
  });
}
