// GET /api/channels/bonanza/status?live=true
// Returns Bonanza connection status from BONANZA_DEV_ID / BONANZA_CERT_ID
// (and BONANZA_ACCESS_TOKEN if present). Never includes credential values.
//
// ?live=true calls testConnection() (getCategories). Without it, this
// route only reports whether the env vars are present.

const { BonanzaConnector } = require("../../../../lib/channels/apiConnectors");
const { requireOwnerSession } = require("../../../../lib/requireSession");

const connector = new BonanzaConnector();

export default async function handler(req, res) {
  const session = await requireOwnerSession(req, res);
  if (!session) return;

  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  try {
    const status = req.query.live === "true"
      ? await connector.testConnection()
      : await connector.getConnectionStatus();
    return res.status(200).json({ ok: true, ...status });
  } catch (err) {
    console.error("[api/channels/bonanza/status]", err.message);
    return res.status(err.statusCode || 500).json({
      ok: false,
      error: err.message,
    });
  }
}
