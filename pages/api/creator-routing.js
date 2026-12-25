// pages/api/creator-routing.js
// JOB-CREATOR-GAPS step 1: destination routing config API.
// GET  -> rules for every category + which destinations can really publish today.
// POST -> save-rule / reset-rule (owner only). Rules are defaults for the draft
//         picker; nothing here publishes anything.

const { requireOwnerSession } = require("../../lib/requireSession");
const routing = require("../../lib/creatorRouting");
const { listChannels } = require("../../lib/channelVideos");

export const config = { api: { bodyParser: { sizeLimit: "200kb" } } };

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireOwnerSession(req, res);
  if (!session) return undefined;
  res.setHeader("Cache-Control", "private, no-store, max-age=0");

  try {
    if (req.method === "GET") {
      const channels = await listChannels();
      const report = await routing.capabilityReport({ env: process.env, channels, tenantId: session.tenantId });
      return res.status(200).json({ ok: true, routing: report });
    }

    const body = req.body || {};
    const action = String(body.action || "");
    if (action === "save-rule") {
      const rules = await routing.saveRule({
        category: body.category,
        channelId: body.channelId ?? null,
        channelGroup: body.channelGroup ?? null,
        sites: body.sites,
      });
      const channels = await listChannels();
      const report = await routing.capabilityReport({ env: process.env, channels, tenantId: session.tenantId });
      return res.status(200).json({ ok: true, rules, routing: report, note: "Routing saved. It is the default for new drafts — Joshua can still override per draft." });
    }
    if (action === "reset-rule") {
      const rules = await routing.resetRule(body.category);
      const channels = await listChannels();
      const report = await routing.capabilityReport({ env: process.env, channels, tenantId: session.tenantId });
      return res.status(200).json({ ok: true, rules, routing: report, note: "Back to the default routing." });
    }
    return res.status(400).json({ ok: false, error: "Unknown action" });
  } catch (err) {
    if (err.statusCode === 400) return res.status(400).json({ ok: false, error: err.message });
    console.error("[creator-routing]", err.message);
    return res.status(500).json({ ok: false, error: "Could not save the routing right now." });
  }
}
