// GET /api/social/youtube/status
// Returns this user's connected YouTube channels with per-channel live
// status. Each channel is its own vault slot (channel_id) with its own
// refresh token, name, thumbnail and subscriber count.
// Safe metadata only — never tokens.
const { requireSession } = require("../../../lib/requireSession");
const supabaseCredentials = require("../../../../lib/supabaseCredentials");
const socialMediaAuth = require("../../../../lib/socialMediaAuth");

function envFor() {
  return {
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY,
    SECRET_KEY: process.env.SECRET_KEY,
  };
}

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const session = await requireSession(req, res);
  if (!session) return;

  const env = envFor();
  const userId = session.userId;
  const wantLive = req.query.live === "true";

  let channels = [];
  try {
    channels = await supabaseCredentials.listYouTubeChannels(env, userId);
  } catch {
    channels = [];
  }

  const results = await Promise.all(
    channels.map(async (ch) => {
      const out = {
        channelId: ch.channelId || null,
        channelTitle: ch.channelTitle || null,
        channelThumbnailUrl: ch.channelThumbnailUrl || null,
        channelSubscriberCount: ch.channelSubscriberCount || null,
        status: "not_connected",
        detail: "No saved login was found for this channel. Connect it once.",
        lastUploadAt: null,
        liveCheckedAt: null,
      };
      if (!ch.channelId) return out;

      // Snapshot (non-live): trust the stored metadata, mark connected when a
      // token row exists.
      if (!wantLive) {
        out.status = "connected";
        out.detail = "A saved login is on file for this channel. Run the live check to verify it.";
        return out;
      }

      // Live check: one safe identity read for this channel's token.
      try {
        const creds = await supabaseCredentials.getSocialMediaCredentials(env, userId, "youtube", {
          channelId: ch.channelId,
        });
        if (!creds?.accessToken) {
          out.status = "not_connected";
          out.detail = "No saved login was found for this channel. Connect it once.";
          return out;
        }
        const channelRes = await fetch(
          `https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&id=${encodeURIComponent(ch.channelId)}`,
          {
            headers: { Authorization: `Bearer ${creds.accessToken}` },
            signal: AbortSignal.timeout(10_000),
          },
        );
        if (!channelRes.ok) {
          const text = await channelRes.text().catch(() => "");
          const refused = /invalid[_ ]grant|expired|revoked|invalid.*token|unauthorized|401/i.test(
            `${channelRes.status} ${text}`,
          );
          if (refused) {
            out.status = "expired";
            out.detail =
              socialMediaAuth.YOUTUBE_TESTING_MODE_WARNING;
          } else {
            out.status = "checking_again";
            out.detail = `This channel could not be reached just now. Checker will retry.`;
          }
          return out;
        }
        const data = await channelRes.json();
        const item = (data.items || [])[0];
        if (!item) {
          out.status = "not_connected";
          out.detail = "This YouTube channel is no longer accessible. Reconnect it.";
          return out;
        }
        out.status = "connected";
        out.detail = "This channel answered its read-only check — the login is working.";
        out.liveCheckedAt = new Date().toISOString();

        // Best-effort last real upload (read-only search, requires no new scope).
        try {
          const searchRes = await fetch(
            `https://www.googleapis.com/youtube/v3/search?part=snippet&channelId=${encodeURIComponent(ch.channelId)}&order=date&maxResults=1&type=video`,
            { headers: { Authorization: `Bearer ${creds.accessToken}` }, signal: AbortSignal.timeout(10_000) },
          );
          if (searchRes.ok) {
            const searchData = await searchRes.json();
            const video = (searchData.items || [])[0];
            if (video?.snippet?.publishedAt) out.lastUploadAt = video.snippet.publishedAt;
          }
        } catch { /* last upload is supplemental */ }

        return out;
      } catch (error) {
        out.status = "checking_again";
        out.detail = `This channel could not be reached just now. Checker will retry.`;
        return out;
      }
    }),
  );

  return res.status(200).json({ ok: true, channels: results, count: results.length });
}
