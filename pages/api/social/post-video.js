// pages/api/social/post-video.js
// Owner session only. Instagram and Facebook use the shared Page tokens.
// YouTube, X, Pinterest, LinkedIn, Snapchat and Threads use the owner's
// connected account (Connect on /social).
//   GET  → the finished commercials and the platforms that are wired.
//   POST → send one video (or, for Threads only, text or an image).
//          body: { platforms, commercial | videoUrl, caption, confirm,
//                  tiktok, pinterest: { boardId, coverImageUrl }, snapchat: { profileId, durationSeconds },
//                  threads: { kind: "VIDEO"|"IMAGE"|"TEXT", imageUrl } }
// Preview is the default and sends nothing. A live post needs confirm: "PUBLISH_LIVE".
// The reply always says, per platform, whether it was really posted.

const { loadEnvConfig } = require("@next/env");
const { requireOwnerSession } = require("../../../lib/requireSession");
const { postVideoByUrl, postThreadsContent, VIDEO_URL_PLATFORMS, PUBLISH_CONFIRM, PLATFORM_POST_NOTES } = require("../../../lib/socialMediaPosters");
const { listCommercials, resolveVideoAddress } = require("../../../lib/commercialFiles");
const { uploadPublicImage } = require("../../../lib/supabaseStorage");
const { getTikTokAccessToken } = require("../../../lib/tiktokAccount");
const { getConnectedAccount } = require("../../../lib/socialAccount");

const USER_TOKEN_PLATFORMS = ["youtube", "twitter", "pinterest", "linkedin", "snapchat", "threads"];

const TIKTOK_SETTING_KEYS = ["mode", "privacyLevel", "allowComment", "allowDuet", "allowStitch", "discloseContent", "yourBrand", "brandedContent", "aiGenerated"];

/** Keeps only the known TikTok settings, with the right types. */
function readTikTokSettings(raw) {
  const out = {};
  if (!raw || typeof raw !== "object") return out;
  for (const key of TIKTOK_SETTING_KEYS) {
    if (key === "privacyLevel") { if (typeof raw.privacyLevel === "string") out.privacyLevel = raw.privacyLevel; }
    else if (key === "mode") { if (raw.mode === "draft") out.mode = "draft"; }
    else if (raw[key] === true) out[key] = true;
  }
  return out;
}

const MAX_CAPTION_INPUT = 70000;

function readString(raw, key, max) {
  if (!raw || typeof raw !== "object" || typeof raw[key] !== "string") return undefined;
  return raw[key].trim().slice(0, max);
}

function readPinterest(raw) {
  const boardId = readString(raw, "boardId", 64);
  const coverImageUrl = readString(raw, "coverImageUrl", 2000);
  return { ...(boardId ? { boardId } : {}), ...(coverImageUrl ? { coverImageUrl } : {}) };
}

function readSnapchat(raw) {
  const profileId = readString(raw, "profileId", 80);
  const duration = raw && typeof raw === "object" ? Number(raw.durationSeconds) : NaN;
  return {
    ...(profileId ? { profileId } : {}),
    ...(Number.isFinite(duration) && duration > 0 ? { durationSeconds: duration } : {}),
  };
}

function readThreads(raw) {
  const kind = raw && (raw.kind === "TEXT" || raw.kind === "IMAGE" || raw.kind === "VIDEO") ? raw.kind : "VIDEO";
  const imageUrl = readString(raw, "imageUrl", 2000);
  return { kind, ...(imageUrl ? { imageUrl } : {}) };
}

function badRequest(res, error) {
  return res.status(400).json({ ok: false, error });
}

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireOwnerSession(req, res);
  if (!session) return;
  loadEnvConfig(process.cwd());

  if (req.method === "GET") {
    return res.status(200).json({
      ok: true,
      platforms: VIDEO_URL_PLATFORMS,
      platformNotes: PLATFORM_POST_NOTES,
      confirmPhrase: PUBLISH_CONFIRM,
      commercials: listCommercials(),
    });
  }

  const { platforms, videoUrl, commercial, caption = "", confirm, tiktok } = req.body || {};
  const pinterest = readPinterest(req.body && req.body.pinterest);
  const snapchat = readSnapchat(req.body && req.body.snapchat);
  const threads = readThreads(req.body && req.body.threads);
  if (!Array.isArray(platforms) || platforms.length === 0 || platforms.length > VIDEO_URL_PLATFORMS.length) {
    return badRequest(res, `Choose one or more of: ${VIDEO_URL_PLATFORMS.join(", ")}`);
  }
  const chosen = [...new Set(platforms.map(String))];
  const unknown = chosen.filter((p) => !VIDEO_URL_PLATFORMS.includes(p));
  if (unknown.length) return badRequest(res, `Not wired for video yet: ${unknown.join(", ")}`);
  if (videoUrl !== undefined && (typeof videoUrl !== "string" || videoUrl.length > 2000)) return badRequest(res, "The video address is not valid");
  if (commercial !== undefined && typeof commercial !== "string") return badRequest(res, "The commercial name is not valid");
  if (typeof caption !== "string" || caption.length > MAX_CAPTION_INPUT) return badRequest(res, "The caption is too long");

  const live = confirm === PUBLISH_CONFIRM;
  const threadsStill = threads.kind === "TEXT" || threads.kind === "IMAGE";
  if (threadsStill && (chosen.length !== 1 || chosen[0] !== "threads")) {
    return badRequest(res, "A text or image Threads post can only go to Threads");
  }
  try {
    const accounts = {};
    for (const platform of chosen) {
      if (!USER_TOKEN_PLATFORMS.includes(platform)) continue;
      try {
        accounts[platform] = await getConnectedAccount(session.userId, platform);
      } catch (err) {
        console.warn(`[api/social/post-video] ${platform} account:`, err.message);
        accounts[platform] = null;
      }
    }

    if (threadsStill) {
      const account = accounts.threads;
      const result = await postThreadsContent(
        { kind: threads.kind, text: caption, imageUrl: threads.imageUrl },
        { live, confirm, accessToken: account && account.accessToken },
      );
      return res.status(200).json({
        ok: true,
        live,
        posted: result.success ? 1 : 0,
        video: { uploaded: false, wouldUpload: false, bytes: null, url: null },
        results: { threads: result },
      });
    }

    const video = await resolveVideoAddress({ videoUrl, commercial }, { live, upload: uploadPublicImage });
    if (!video.ok) return badRequest(res, video.error);

    const tiktokAccessToken = chosen.includes("tiktok") ? await getTikTokAccessToken(session.userId) : null;
    const tiktokSettings = readTikTokSettings(tiktok);
    const results = {};
    for (const platform of chosen) {
      const account = accounts[platform];
      results[platform] = platform === "tiktok"
        ? await postVideoByUrl("tiktok", { videoUrl: video.videoUrl, caption, tiktok: tiktokSettings }, { live, confirm, tiktokAccessToken })
        : await postVideoByUrl(platform, { videoUrl: video.videoUrl, caption, pinterest, snapchat, kind: threads.kind }, {
            live,
            confirm,
            accessToken: account && account.accessToken,
            linkedinUrn: account && account.additionalData && account.additionalData.linkedinUrn,
          });
    }
    const posted = Object.values(results).filter((r) => r.success).length;
    return res.status(200).json({
      ok: true,
      live,
      posted,
      video: { uploaded: video.uploaded, wouldUpload: Boolean(video.wouldUpload), bytes: video.bytes || null, url: video.uploaded ? video.videoUrl : null },
      results,
    });
  } catch (err) {
    console.error("[api/social/post-video]", err.message);
    return res.status(500).json({ ok: false, error: "The video could not be sent" });
  }
}
