// POST /api/setup/auto-sync  body: { enabled: boolean }
// Turns the Automatic stock sync switch on or off for the caller's tenant.
// Turning it on is refused (409) until eBay is really connected, because that
// is the only site stock sync works with today.

const { z } = require("zod");
const { requireSession } = require("../../../lib/requireSession");
const { setAutoSync } = require("../../../lib/setupGuide/service");

const bodySchema = z.object({ enabled: z.boolean() });

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return;
  const parsed = bodySchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ ok: false, error: "Send { \"enabled\": true } or { \"enabled\": false }." });
  }
  try {
    const guide = await setAutoSync(session, parsed.data.enabled);
    return res.status(200).json({ ok: true, ...guide });
  } catch (err) {
    if (err.statusCode === 409) return res.status(409).json({ ok: false, error: err.message });
    console.error("[api/setup/auto-sync]", err.message);
    return res.status(500).json({ ok: false, error: "Could not change the sync switch. Try again in a moment." });
  }
}
