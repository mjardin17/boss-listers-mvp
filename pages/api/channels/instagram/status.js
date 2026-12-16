// Instagram's live status uses the same settings-first resolver as Checker.
const { requireOwnerSession } = require("../../../../lib/requireSession");
const { checkSocialAccount } = require("../../../../lib/socialAccountHealth");

export default async function handler(req, res) {
  const session = await requireOwnerSession(req, res);
  if (!session) return;
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  try {
    const result = await checkSocialAccount("instagram", {
      env: process.env,
      userId: session.userId,
      allowSharedSettings: true,
      live: req.query.live === "true",
    });
    const status = result.status === "working" ? "connected" : result.status === "not_connected" ? "not_connected" : "configuration_required";
    return res.status(200).json({ ok: true, status, reasonCode: result.status, retryable: result.status === "network_problem", detail: result.detail });
  } catch (err) {
    console.error("[api/channels/instagram/status]", err?.message || err);
    return res.status(503).json({ ok: false, error: "Instagram status could not be checked." });
  }
}
