// GET /api/channels/whatnot/shipping-profiles. Only safe display metadata is returned.
const { requireSession } = require("../../../../lib/requireSession");
const { WhatnotConnector } = require("../../../../lib/channels/WhatnotConnector");

export default async function handler(req, res) {
  if (req.method !== "GET") { res.setHeader("Allow", "GET"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  const session = await requireSession(req, res);
  if (!session) return;
  try {
    const profiles = await new WhatnotConnector().getDimensionProfiles({ tenantId: session.tenantId });
    return res.status(200).json({ ok: true, profiles: profiles.map((profile) => ({ id: String(profile.id), name: String(profile.name || profile.id), active: profile.active !== false })) });
  } catch {
    return res.status(502).json({ ok: false, error: "Could not read Whatnot shipping profiles." });
  }
}
