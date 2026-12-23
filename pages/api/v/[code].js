// GET /api/v/[code] — public short tracked link redirect for video drafts.
// Counts the click locally and redirects (302) to the stored real listing URL
// carrying utm_source=<channel>, utm_medium=video, utm_campaign=<draftId>, ref=<code>.
// Never redirects to arbitrary query-supplied URLs; only stored http/https URLs.

const { recordVideoLinkClick, isHttpUrl } = require("../../../lib/videoTracking");

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.setHeader("Allow", "GET, HEAD");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const code = String(req.query?.code || "").trim();
  if (!/^[a-zA-Z0-9_-]{4,40}$/.test(code)) {
    return res.status(400).json({ ok: false, error: "Invalid link code." });
  }

  try {
    const link = await recordVideoLinkClick(code);
    if (!link || !isHttpUrl(link.trackedUrl)) {
      return res.status(404).json({ ok: false, error: "Link not found." });
    }
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Location", link.trackedUrl);
    return res.status(302).end();
  } catch (err) {
    console.error("[api/v/:code]", err.message);
    return res.status(500).json({ ok: false, error: "Redirect failed." });
  }
}
