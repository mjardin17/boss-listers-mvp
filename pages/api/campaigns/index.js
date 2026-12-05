// GET  /api/campaigns  → saved campaign previews for this owner.
// POST /api/campaigns  → build a preview from a filter. Posts nothing.

const { loadEnvConfig } = require("@next/env");
const { requireOwnerSession } = require("../../../lib/requireSession");
const { listCampaignProducts } = require("../../../lib/supabaseInventory");
const { buildCampaign, commercialPipelineAvailable, PUBLISH_CONFIRM } = require("../../../lib/campaigns/engine");
const { createStore } = require("../../../lib/campaigns/store");
const { storeOrigin } = require("../../../lib/catalogItems");

const store = createStore();

function summary(campaign) {
  return {
    id: campaign.id,
    name: campaign.name,
    status: campaign.status,
    createdAt: campaign.createdAt,
    startDay: campaign.startDay,
    days: campaign.days,
    summary: campaign.summary,
  };
}

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireOwnerSession(req, res);
  if (!session) return;
  loadEnvConfig(process.cwd());

  try {
    if (req.method === "GET") {
      const data = store.read(session.tenantId);
      return res.status(200).json({
        ok: true,
        confirmPhrase: PUBLISH_CONFIRM,
        campaigns: data.campaigns.map(summary),
      });
    }

    const body = req.body || {};
    const rows = await listCampaignProducts(session.tenantId);
    const campaign = await store.withTenant(session.tenantId, async (data) => {
      const built = buildCampaign(rows, {
        filter: body.filter,
        limits: body.limits,
        days: body.days,
        posted: data.posted,
        pipelineAvailable: commercialPipelineAvailable(),
        storeUrl: storeOrigin(),
      });
      store.saveCampaign(data, built);
      store.write(session.tenantId, data);
      return built;
    });
    return res.status(200).json({ ok: true, posted: false, confirmPhrase: PUBLISH_CONFIRM, campaign });
  } catch (err) {
    const status = err.statusCode || 500;
    if (status >= 500) console.error("[api/campaigns]", err.message);
    return res.status(status).json({
      ok: false,
      error: status >= 500 ? "The campaign could not be built" : err.message,
    });
  }
}
