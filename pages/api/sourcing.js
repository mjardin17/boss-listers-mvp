const { createClient } = require("@supabase/supabase-js");
const { requireOwnerSession } = require("../../lib/requireSession");
const { fetchTrends } = require("../../lib/research/googleTrends");
const { fetchSoldComps } = require("../../lib/compsIntelligence");
const { scanTrending, searchCheapestSources } = require("../../lib/sourcingService");
const { titleKey } = require("../../lib/sourcingFinder");
const { makeBuyListEntry, mergeBuyListEntry } = require("../../lib/sourcingBuyList");

function db() {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) throw new Error("Sourcing storage is not configured");
  return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
}

async function soldOrders(tenantId) {
  const since = new Date(Date.now() - 90 * 86400000).toISOString();
  const { data, error } = await db().from("orders").select("marketplace,sold_at,created_at,order_items(title,name,quantity)")
    .eq("tenant_id", tenantId)
    .or(`sold_at.gte.${since},and(sold_at.is.null,created_at.gte.${since})`)
    .order("sold_at", { ascending: false, nullsFirst: false }).order("created_at", { ascending: false }).limit(500);
  if (error) throw error;
  return data || [];
}

async function readBuyList(userId) {
  const { data, error } = await db().from("sourcing_sessions").select("session_date,summary")
    .eq("user_id", userId).order("session_date", { ascending: false }).limit(1000);
  if (error) throw error;
  const seen = new Set(), entries = [];
  for (const row of data || []) for (const item of Array.isArray(row.summary?.buyList) ? row.summary.buyList : []) {
    const key = String(item.id || `${titleKey(item.title)}|${item.sourceUrl || ""}`);
    if (!seen.has(key)) { seen.add(key); entries.push(item); }
  }
  return entries.slice(0, 250);
}

async function addBuyListItem(userId, input) {
  const made = makeBuyListEntry(input);
  if (made.error) return made;
  const candidate = made.item;
  const today = new Date().toISOString().slice(0, 10);
  const client = db();
  const { data: existing, error: readError } = await client.from("sourcing_sessions").select("summary")
    .eq("user_id", userId).eq("session_date", today).maybeSingle();
  if (readError) throw readError;
  const summary = existing?.summary && typeof existing.summary === "object" ? existing.summary : {};
  const merged = mergeBuyListEntry(summary.buyList, candidate);
  if (merged.duplicate) return { item: merged.item, duplicate: true };
  const updated = { ...summary, buyList: merged.items };
  const { error } = await client.from("sourcing_sessions").upsert({ user_id: userId, session_date: today, summary: updated, updated_at: new Date().toISOString() }, { onConflict: "user_id,session_date" });
  if (error) throw error;
  return { item: candidate, duplicate: false };
}

export default async function handler(req, res) {
  const session = await requireOwnerSession(req, res);
  if (!session) return;
  const mode = String(req.query.mode || req.body?.mode || "");
  try {
    if (req.method === "GET" && mode === "buylist") return res.status(200).json({ ok: true, items: await readBuyList(session.userId) });
    if (req.method === "GET" && mode === "trends") {
      const [trendFeed, orders] = await Promise.all([fetchTrends(), soldOrders(session.tenantId)]);
      const items = await scanTrending({
        orders,
        googleItems: trendFeed.items || [],
        limit: 16,
        fetchComps: (query) => fetchSoldComps({ query, source: "sourcing_finder_trend", stage: "rising_item_scan" }),
      });
      return res.status(200).json({ ok: true, items, googleTrendsOk: trendFeed.ok, ownSalesIncluded: orders.filter((o) => /ebay/i.test(String(o.marketplace || ""))).length, note: "Ranks combine Google Trends daily search activity, your recent eBay order history, and verified sold-comps counts/prices. No sales are guaranteed." });
    }
    if (req.method === "POST" && req.body?.action === "search") {
      const query = String(req.body.query || "").trim().slice(0, 160);
      const report = await searchCheapestSources(query, { fetchComps: (q) => fetchSoldComps({ query: q, source: "sourcing_finder_source_search", stage: "source_cost_estimate" }) });
      return res.status(report.ok ? 200 : 400).json(report);
    }
    if (req.method === "POST" && req.body?.action === "add") {
      const result = await addBuyListItem(session.userId, req.body.item || {});
      if (result.error) return res.status(400).json({ ok: false, error: result.error });
      return res.status(200).json({ ok: true, ...result, note: "Saved to your buy list only. Nothing was purchased." });
    }
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Use GET mode=trends or mode=buylist, or POST an action." });
  } catch (error) {
    console.error("[sourcing]", error.message);
    return res.status(502).json({ ok: false, error: "Sourcing data could not be loaded or saved. No purchase was made." });
  }
}
