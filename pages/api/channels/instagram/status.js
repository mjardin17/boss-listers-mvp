// GET /api/channels/instagram/status?live=true
// Instagram connection from the same token Storefronts uses
// (IG_ACCESS_TOKEN or INSTAGRAM_ACCESS_TOKEN). There is no Connect button:
// the token is set on the server, same as the Facebook Page token.
//
// ?live=true calls testConnection() — a real Graph API read of /me.
// Without it, this only reports whether that token is present.

const { InstagramConnector } = require("../../../../lib/channels/apiConnectors");
const { requireOwnerSession } = require("../../../../lib/requireSession");

const connector = new InstagramConnector();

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
    console.error("[api/channels/instagram/status]", err.message);
    return res.status(err.statusCode || 500).json({
      ok: false,
      error: err.message,
    });
  }
}
