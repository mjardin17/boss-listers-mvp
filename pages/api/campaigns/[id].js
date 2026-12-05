// GET  /api/campaigns/:id → one preview.
// POST /api/campaigns/:id → approve a batch, prepare one commercial file, or
// publish. Publish is a preview unless confirm is PUBLISH_LIVE on an approved batch.
// It never creates, ends, or reprices a marketplace listing.

const { loadEnvConfig } = require("@next/env");
const { requireOwnerSession } = require("../../../lib/requireSession");
const { approveBatch, runBatch, prepareCreative, PUBLISH_CONFIRM } = require("../../../lib/campaigns/engine");
const { createStore } = require("../../../lib/campaigns/store");
const { makeCommercial } = require("../../../lib/commercialMaker");
const { listCommercials, resolveVideoAddress } = require("../../../lib/commercialFiles");
const { postVideoByUrl, postPhotoByUrl } = require("../../../lib/socialMediaPosters");
const { uploadPublicImage } = require("../../../lib/supabaseStorage");
const { getTikTokAccessToken } = require("../../../lib/tiktokAccount");

const store = createStore();
const ID_RULE = /^cmp_[a-f0-9]{16}$/;

function findCampaign(data, id) {
  return data.campaigns.find((campaign) => campaign.id === id) || null;
}

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireOwnerSession(req, res);
  if (!session) return;
  loadEnvConfig(process.cwd());

  const id = Array.isArray(req.query.id) ? req.query.id[0] : req.query.id;
  if (typeof id !== "string" || !ID_RULE.test(id)) {
    return res.status(400).json({ ok: false, error: "Campaign not found" });
  }

  try {
    if (req.method === "GET") {
      const campaign = findCampaign(store.read(session.tenantId), id);
      if (!campaign) return res.status(404).json({ ok: false, error: "Campaign not found" });
      return res.status(200).json({ ok: true, confirmPhrase: PUBLISH_CONFIRM, campaign });
    }

    const body = req.body || {};
    const action = body.action;
    if (action !== "approve" && action !== "publish" && action !== "prepare") {
      return res.status(400).json({ ok: false, error: "Choose approve, prepare, or publish" });
    }

    const payload = await store.withTenant(session.tenantId, async (data) => {
      const campaign = findCampaign(data, id);
      if (!campaign) return { status: 404, body: { ok: false, error: "Campaign not found" } };

      if (action === "prepare") {
        const prepared = await prepareCreative(campaign, body.sku, { makeCommercial });
        if (!prepared.ok) return { status: 400, body: { ok: false, error: prepared.error, posted: false } };
        store.saveCampaign(data, campaign);
        store.write(session.tenantId, data);
        return { status: 200, body: { ok: true, posted: false, prepare: prepared, campaign } };
      }

      if (action === "approve") {
        const approved = approveBatch(campaign, { day: body.day, slotIds: body.slotIds });
        if (!approved.ok) return { status: 400, body: { ok: false, error: approved.error } };
        store.saveCampaign(data, campaign);
        store.write(session.tenantId, data);
        return { status: 200, body: { ok: true, approved: approved.approved, posted: false, campaign } };
      }

      const live = body.confirm === PUBLISH_CONFIRM;
      let tiktokAccessToken = null;
      const day = typeof body.day === "string" ? body.day : "";
      const needsTikTok = live && campaign.queue.some((slot) => slot.platform === "tiktok" && slot.status === "approved" && (!day || slot.day === day));
      if (needsTikTok) {
        try { tiktokAccessToken = await getTikTokAccessToken(session.userId); }
        catch { console.error("[api/campaigns] TikTok token unavailable"); }
      }
      const names = new Set(listCommercials().map((file) => file.name));
      const sent = await runBatch(campaign, { day: body.day, slotIds: body.slotIds, confirm: body.confirm }, {
        postVideoByUrl,
        postPhotoByUrl,
        resolveVideoAddress,
        upload: uploadPublicImage,
        commercialReady: (name) => names.has(name),
        tiktok: body.tiktok,
        tiktokAccessToken,
      });
      if (!sent.ok) return { status: 400, body: { ...sent, campaign } };
      if (sent.posted) store.rememberPosted(data, sent.results);
      store.saveCampaign(data, campaign);
      store.write(session.tenantId, data);
      return { status: 200, body: { ...sent, campaign } };
    });
    return res.status(payload.status).json(payload.body);
  } catch (err) {
    const status = err.statusCode || 500;
    if (status >= 500) console.error("[api/campaigns/id]", err.message);
    return res.status(status).json({
      ok: false,
      error: status >= 500 ? "The campaign could not be updated" : err.message,
    });
  }
}
