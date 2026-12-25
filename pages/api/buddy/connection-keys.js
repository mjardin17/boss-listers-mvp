// GET  /api/buddy/connection-keys — saved paste-once key status per site
//      (configured?, last 4 chars only, last read-only test result, plain
//      storage wording). Never returns a key value.
// POST /api/buddy/connection-keys — owner-only. { siteId, values } tests
//      the pasted key with ONE cheap read-only call and, only if the site
//      accepts it, saves it into the existing encrypted credential store
//      (lib/connectionKeyVault.js). { siteId, action: "retest" } re-runs
//      that read-only check on the key already in the vault. Josh never
//      edits .env files; values are never logged or echoed.
const { requireSession, requireOwnerSession } = require("../../../lib/requireSession");
const { listSiteKeyStatuses, saveAndTestSiteKey, retestSiteKey } = require("../../../lib/connectionKeyVault");

export default async function handler(req, res) {
  if (req.method === "GET") {
    const session = await requireSession(req, res);
    if (!session) return;
    try {
      const sites = await listSiteKeyStatuses({ env: process.env, userId: session.userId });
      return res.status(200).json({ ok: true, checkedAt: new Date().toISOString(), sites });
    } catch {
      console.error("[connection-keys] saved key status could not be read");
      return res.status(200).json({ ok: false, checkedAt: new Date().toISOString(), sites: [], error: "Saved key status could not be read right now." });
    }
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  // Saving/testing the shared workspace keys is owner-only, like the
  // Whatnot token connect and the live social check.
  const session = await requireOwnerSession(req, res);
  if (!session) return;
  try {
    const siteId = String(req.body?.siteId || "").trim().toLowerCase();
    if (req.body?.action === "retest") {
      const result = await retestSiteKey({ env: process.env, userId: session.userId, siteId });
      return res.status(200).json(result);
    }
    const result = await saveAndTestSiteKey({
      env: process.env,
      userId: session.userId,
      siteId,
      values: req.body?.values,
    });
    // Missing/misshaped fields are a client error; a site that rejects (or
    // cannot be reached) is a 200 with ok:false so the row can say why.
    return res.status(Array.isArray(result.errors) ? 400 : 200).json(result);
  } catch {
    console.error("[connection-keys] key check/save failed");
    return res.status(500).json({ ok: false, error: "connection_key_failed" });
  }
}
