const { requireOwnerSession } = require("../../../lib/requireSession");
const { browser, buildEbayAuthorizeUrl, finishEbayReconnect } = require("../../../lib/buddy/browser");

export default async function handler(req, res) {
  if (!["GET", "POST"].includes(req.method)) {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireOwnerSession(req, res);
  if (!session) return;

  if (req.method === "GET") return res.status(200).json({ ok: true, ...(await browser.getSnapshot()) });

  const { action } = req.body || {};
  try {
    if (action === "start") {
      const state = String(req.body.state || "");
      const url = buildEbayAuthorizeUrl({ state });
      const result = await browser.start({ task: "reconnect-ebay", state, url });
      return res.status(200).json({ ok: true, ...result });
    }
    if (action === "click") return res.status(200).json({ ok: true, ...(await browser.click(req.body)) });
    if (action === "type") return res.status(200).json({ ok: true, ...(await browser.type(req.body.text)) });
    if (action === "takeover") return res.status(200).json({ ok: true, ...(await browser.setMode("human")) });
    if (action === "giveback") return res.status(200).json({ ok: true, ...(await browser.setMode("buddy")) });
    if (action === "cancel") {
      await browser.stop();
      return res.status(200).json({ ok: true, active: false, stage: "idle", message: "Buddy's browser is closed." });
    }
    if (action === "complete") {
      const { EbayConnector } = require("../../../lib/channels/apiConnectors");
      const { createClient } = require("@supabase/supabase-js");
      const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
      const { result, check } = await finishEbayReconnect({
        browser,
        state: req.body.state,
        tenantId: session.tenantId,
        probe: (tenantId) => new EbayConnector().testTenantConnection(tenantId),
        persist: async (row) => {
          const { error } = await db.from("connection_keeper_status").upsert(row, { onConflict: "id" });
          if (error) throw new Error("eBay passed its live check, but the reconnect reminder could not be cleared.");
        },
      });
      return res.status(200).json({ ok: true, ...result, live: { status: check.status, detail: "Your eBay account passed the live check." } });
    }
    return res.status(400).json({ ok: false, error: "Unknown browser action." });
  } catch (error) {
    return res.status(400).json({ ok: false, error: error.message || "Buddy's browser action did not complete." });
  }
}
