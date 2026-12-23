// pages/api/keyword-funnel.js
// The keyword funnel API (owner only). Per-post on/off switches are Joshua's;
// nothing replies until he turns the funnel on for a specific post.
//   GET            -> per-platform rule report (with citations), switches, log
//   POST set-keyword    {keyword, storeUrl?}
//   POST enable-post    {platform, postId}   <- Joshua's per-post switch ON
//   POST disable-post   {platform, postId}   <- OFF
//   POST scan           {platform, postId, dryRun=true}  (scan matches; sends nothing when dryRun)

const { requireOwnerSession } = require("../../lib/requireSession");
const { reportPerPlatform } = require("../../lib/keywordFunnel/rules");
const log = require("../../lib/keywordFunnel/log");
const funnel = require("../../lib/keywordFunnel/funnel");

export const config = { api: { bodyParser: { sizeLimit: "200kb" } } };

const PLATFORMS = new Set(["instagram", "facebook", "tiktok"]);

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireOwnerSession(req, res);
  if (!session) return undefined;
  res.setHeader("Cache-Control", "private, no-store, max-age=0");

  try {
    if (req.method === "GET") {
      const state = await log.readState();
      const rules = reportPerPlatform();
      const view = await log.readLog({ limit: 50 });
      return res.status(200).json({
        ok: true,
        rules,
        keyword: state.keyword,
        storeUrl: state.storeUrl || funnel.STORE_URL_RULE(),
        enabledPosts: view.enabledPosts,
        replies: view.replies,
        maxPerHour: log.maxPerHour(),
        connections: {
          instagram: Boolean(process.env.IG_ACCESS_TOKEN || process.env.INSTAGRAM_ACCESS_TOKEN),
          facebook: Boolean(process.env.FB_ACCESS_TOKEN || process.env.FACEBOOK_PAGE_ACCESS_TOKEN),
          instagramMessaging: String(process.env.IG_MESSAGING_ENABLED || "") === "true",
          facebookMessaging: String(process.env.FB_MESSAGING_ENABLED || "") === "true",
          tiktok: false, // no automated TikTok path exists by design
        },
      });
    }

    const body = req.body || {};
    const action = String(body.action || "");
    if (action === "set-keyword") {
      const saved = await log.setKeyword(body.keyword, body.storeUrl);
      return res.status(200).json({ ok: true, ...saved, note: "Keyword saved. Posts stay off until you switch them on." });
    }
    if (action === "enable-post" || action === "disable-post") {
      const platform = String(body.platform || "");
      const postId = String(body.postId || "").trim();
      if (!PLATFORMS.has(platform)) return res.status(400).json({ ok: false, error: "platform must be instagram, facebook or tiktok" });
      if (!postId) return res.status(400).json({ ok: false, error: "postId is required" });
      if (action === "enable-post" && platform === "tiktok") {
        return res.status(400).json({ ok: false, error: "TikTok has no automated reply path — replies there are manual (see the rules report)." });
      }
      const switched = await log.setPostEnabled(platform, postId, action === "enable-post");
      return res.status(200).json({
        ok: true,
        enabledPost: switched,
        note:
          action === "enable-post"
            ? "Funnel ON for this post. Scans may now reply to keyword comments, within the caps and rules."
            : "Funnel OFF for this post. Nothing will be sent.",
      });
    }
    if (action === "scan") {
      const platform = String(body.platform || "");
      const postId = String(body.postId || "").trim();
      if (!PLATFORMS.has(platform)) return res.status(400).json({ ok: false, error: "platform must be instagram, facebook or tiktok" });
      if (!postId) return res.status(400).json({ ok: false, error: "postId is required" });
      const dryRun = body.dryRun !== false;
      const report = await funnel.scanAndReply({ platform, postId, dryRun, env: process.env });
      return res.status(200).json({ ok: true, report, note: dryRun ? "Dry run: matched comments only, nothing sent." : "Replies sent within the caps and platform rules; every reply is in the log." });
    }
    return res.status(400).json({ ok: false, error: "Unknown action" });
  } catch (err) {
    console.error("[keyword-funnel]", err.message);
    return res.status(500).json({ ok: false, error: "The funnel could not do that right now." });
  }
}
