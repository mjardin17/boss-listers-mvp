// POST /api/where-to-post/recommend — per-product ranked destinations.
// Body: { item: { type, title?, brand?, set?, character?, franchise?, keywords?, description?, price? } }
// Uses the registry (seed + Joshua's own) plus any cached finder results for
// the same product type, so the join-first screen can suggest finder hits.
// Read-only: nothing posts, nothing joins.

const { requireSession } = require("../../../lib/requireSession");
const { getState } = require("../../../lib/whereToPost/registry");
const { recommend } = require("../../../lib/whereToPost/recommender");
const { readCache, loadCache } = require("../../../lib/whereToPost/cache");
const { PRODUCT_TYPES } = require("../../../lib/whereToPost/seed");

export const config = { api: { bodyParser: { sizeLimit: "1mb" } } };

const VALID_TYPES = new Set(PRODUCT_TYPES.map((p) => p.id));

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return undefined;

  res.setHeader("Cache-Control", "private, no-store, max-age=0");

  try {
    const body = req.body || {};
    const rawType = String(body.item?.type || body.type || "other").trim();
    const type = VALID_TYPES.has(rawType) ? rawType : "other";
    const item = {
      type,
      title: String(body.item?.title || body.title || "").slice(0, 300),
      brand: String(body.item?.brand || body.brand || "").slice(0, 120),
      set: String(body.item?.set || body.set || "").slice(0, 120),
      character: String(body.item?.character || body.character || "").slice(0, 120),
      franchise: String(body.item?.franchise || body.franchise || "").slice(0, 120),
      keywords: Array.isArray(body.item?.keywords) ? body.item.keywords.slice(0, 12).map((k) => String(k).slice(0, 60)) : [],
      description: String(body.item?.description || body.description || "").slice(0, 2000),
      price: Number.isFinite(Number(body.item?.price ?? body.price)) ? Number(body.item?.price ?? body.price) : undefined,
    };

    const state = await getState();

    // Finder candidates already cached for this type feed the join-first list.
    let finderCandidates = [];
    try {
      const cache = await loadCache();
      const hit = readCache(cache, type, { now: new Date() });
      if (hit?.value?.platforms) {
        finderCandidates = hit.value.platforms
          .filter((p) => p.platform !== "tiktok") // tags are not communities to join
          .flatMap((p) => p.entries || [])
          .map((e) => ({
            id: e.id,
            platform: e.platform,
            name: e.name,
            url: e.joinUrl || e.url,
            why: e.why,
            rulesSentence: e.rulesSentence,
            label: e.label,
            joined: false,
          }));
      }
    } catch {
      finderCandidates = [];
    }

    const rec = recommend({
      item,
      destinations: Object.values(state.destinations),
      finderCandidates,
      now: new Date(),
    });

    return res.status(200).json({ ok: true, item, recommendations: rec });
  } catch (err) {
    console.error("[where-to-post/recommend]", err);
    return res.status(500).json({ ok: false, error: "Recommendation failed" });
  }
}
