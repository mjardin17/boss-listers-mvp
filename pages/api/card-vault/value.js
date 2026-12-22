const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
const { createCardValueRepository, saveManualMatch, localSnapshotDate } = require("../../../lib/cardValue/snapshot");
const { buildDashboard } = require("../../../lib/cardValue/totals");

function serviceDatabase() {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return null;
  const { createClient } = require("@supabase/supabase-js");
  return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
}

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return;
  if (!enforceTenantRateLimit(session, res, "card-vault-value", { max: req.method === "POST" ? 15 : 60 })) return;
  const db = serviceDatabase();
  if (!db) return res.status(503).json({ ok: false, error: "Card value history is not configured on this server." });
  const repo = createCardValueRepository(db);
  res.setHeader("Cache-Control", "private, no-store, max-age=0");

  if (req.method === "POST") {
    const { cardId, productId, subTypeName } = req.body || {};
    if (typeof cardId !== "string" || cardId.length > 160 || productId == null || typeof subTypeName !== "string" || subTypeName.length > 80) {
      return res.status(400).json({ ok: false, error: "Choose a listed card and finish option." });
    }
    try {
      const selection = await saveManualMatch({
        repo, userId: session.userId, cardId, productId, subTypeName,
        snapshotDate: localSnapshotDate(),
      });
      return res.status(200).json({ ok: true, selection });
    } catch (error) {
      return res.status(400).json({ ok: false, error: error.message || "Could not save that card match." });
    }
  }

  try {
    const cards = await repo.getCards(session.userId);
    const matches = await repo.getMatches(session.userId, cards.map((card) => String(card.id)));
    const since = new Date();
    since.setDate(since.getDate() - 35);
    const recentSnapshots = await repo.getSnapshots(session.userId, localSnapshotDate(since));
    const latest = await repo.getLatestSnapshot(session.userId);
    const latestDayRows = latest?.snapshot_date ? await repo.getSnapshotsForDay(session.userId, latest.snapshot_date) : [];
    const uniqueSnapshots = new Map([...recentSnapshots, ...latestDayRows].map((row) => [`${row.card_id}:${row.snapshot_date}`, row]));
    const dashboard = buildDashboard({ cards, matches, snapshots: [...uniqueSnapshots.values()] });
    return res.status(200).json({ ok: true, ...dashboard });
  } catch {
    return res.status(503).json({ ok: false, error: "Card Vault value history is unavailable. Apply the additive value migration before using it." });
  }
}
