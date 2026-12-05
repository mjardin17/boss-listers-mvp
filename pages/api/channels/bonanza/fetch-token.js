// POST /api/channels/bonanza/fetch-token
// Calls Bonanza fetchToken, saves the authToken privately as
// BONANZA_ACCESS_TOKEN in .env.local, and returns only the
// authenticationURL (not a secret) plus expiration. Never returns
// or logs the token, dev id, or cert id.
//
// Optional body: { validationCompleteURL }
// The seller must then open authenticationURL and approve access.

const path = require("path");
const { BonanzaConnector } = require("../../../../lib/channels/apiConnectors");
const { requireOwnerSession } = require("../../../../lib/requireSession");
const { upsertEnvLocal } = require("../../../../lib/upsertEnvLocal");

const connector = new BonanzaConnector();

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const session = await requireOwnerSession(req, res);
  if (!session) return;

  try {
    const result = await connector.fetchToken({
      validationCompleteURL: req.body?.validationCompleteURL,
    });
    upsertEnvLocal(path.join(process.cwd(), ".env.local"), {
      BONANZA_ACCESS_TOKEN: result.authToken,
    });
    process.env.BONANZA_ACCESS_TOKEN = result.authToken;
    return res.status(200).json({
      ok: true,
      ack: result.ack,
      authenticationURL: result.authenticationURL,
      hardExpirationTime: result.hardExpirationTime,
      detail: "User token saved privately. Open the authentication URL and approve listing access, then you can post items to Bonanza.",
    });
  } catch (err) {
    console.error("[api/channels/bonanza/fetch-token]", err.code || "error", err.message);
    return res.status(err.statusCode || 500).json({
      ok: false,
      code: err.code || "internal_error",
      error: err.message,
    });
  }
}
