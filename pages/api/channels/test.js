// POST /api/channels/test   body: { channel: "etsy" }
// Runs a REAL authenticated API test for one channel. This is the only
// path that can ever produce status "connected".

const { API_CONNECTORS } = require("../../../lib/channels/registry");

const { requireSession } = require("../../../lib/requireSession");

export default async function handler(req, res) {
  const session = await requireSession(req, res);
  if (!session) return;

  try {
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return res.status(405).json({ ok: false, error: "Method not allowed" });
    }
    const { channel } = req.body || {};
    if (channel === "whatnot") {
      const result = await API_CONNECTORS.whatnot.testTenantConnection(session.tenantId);
      return res.status(200).json({ ok: true, channel, ...result });
    }
    const connector = API_CONNECTORS[channel];
    if (!connector) {
      return res.status(400).json({ ok: false, error: `Unknown or non-API channel: ${channel}` });
    }
    // Signed-in customers: test THEIR connected account (the one the sign-in saved).
    // The shared env credential is only used when there is no tenant to check.
    // The button asks for a live test. Signed-in tenants test their own account;
    // connectors with a live probe (e.g. Facebook page check) run it; the rest fall back to status.
    let result;
    if (session.tenantId && typeof connector.testTenantConnection === "function") {
      result = await connector.testTenantConnection(session.tenantId);
    } else if (typeof connector.testConnection === "function") {
      result = await connector.testConnection();
    } else {
      result = await connector.getConnectionStatus();
    }
    return res.status(200).json({ ok: true, channel, ...result });
  } catch (err) {
    console.error("[api/channels/test]", err.message);
    return res.status(err.statusCode || 500).json({ ok: false, error: err.message });
  }
}
