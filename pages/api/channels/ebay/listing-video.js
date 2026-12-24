// pages/api/channels/ebay/listing-video.js
// Owner session only.
//   GET  -> list commercials already made for this listing + tenant's uploaded videos + latest video job status (zero eBay calls).
//           With ?action=stream&videoPath=... streams the caller's own uploaded video with Range support.
//   POST -> action:
//     - "preview": dry-run video check + signed approval binding (zero eBay calls).
//     - "send":    requires explicit yes bound via signed approvalToken to THIS exact account,
//                  video SHA-256, and listing identity. Runs official eBay Media API
//                  (createVideo -> uploadVideo -> getVideo) and attaches using the SAME official
//                  listing API (Inventory API or Trading API) with deep before/after diff + safe rollback.
//     - "poll":    checks eBay's processing status for an uploaded video and attaches once LIVE.

const fs = require("node:fs");
const path = require("node:path");
const { loadEnvConfig } = require("@next/env");
const { requireOwnerSession } = require("../../../../lib/requireSession");
const {
  SEND_VIDEO_CONFIRM,
  makeListingKey,
  listVideosForListing,
  resolveAllowedVideoPath,
  createVideoJobStore,
  presentJob,
  previewListingVideo,
  sendVideoToEbayListing,
  pollEbayListingVideoJob,
  previewVideoDraftForEbay,
  sendVideoDraftToEbay,
  pollVideoDraftEbayStatus,
} = require("../../../../lib/ebayListingVideo");
const statusConfig = require("../../../../config/ebay-video-status.json");

export const config = { maxDuration: 300 };

const MIME_BY_EXT = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska",
  ".avi": "video/x-msvideo",
};

function readListingFromQuery(query = {}) {
  return {
    listingId: query.listingId ? String(query.listingId).trim() : null,
    sku: query.sku ? String(query.sku).trim() : null,
    offerId: query.offerId ? String(query.offerId).trim() : null,
    title: query.title ? String(query.title).trim() : null,
    slug: query.slug ? String(query.slug).trim() : null,
    listedOnEbay: query.listedOnEbay === "true" || query.listedOnEbay === "1",
  };
}

function readListingFromBody(raw = {}) {
  if (!raw || typeof raw !== "object") return {};
  return {
    listingId: raw.listingId ? String(raw.listingId).trim() : null,
    sku: raw.sku ? String(raw.sku).trim() : null,
    offerId: raw.offerId ? String(raw.offerId).trim() : null,
    title: raw.title ? String(raw.title).trim() : null,
    slug: raw.slug ? String(raw.slug).trim() : null,
    description: raw.description ? String(raw.description).trim() : null,
    listedOnEbay: Boolean(raw.listedOnEbay),
  };
}

function streamVideoFile(req, res, filePath) {
  const stat = fs.statSync(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_BY_EXT[ext] || "application/octet-stream";
  const range = req.headers.range;

  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Accept-Ranges", "bytes");

  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
    if (!m) {
      res.setHeader("Content-Range", `bytes */${stat.size}`);
      return res.status(416).end();
    }
    const start = m[1] ? Number(m[1]) : 0;
    const end = m[2] ? Math.min(Number(m[2]), stat.size - 1) : stat.size - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= stat.size) {
      res.setHeader("Content-Range", `bytes */${stat.size}`);
      return res.status(416).end();
    }
    res.writeHead(206, {
      "Content-Range": `bytes ${start}-${end}/${stat.size}`,
      "Content-Length": end - start + 1,
      "Content-Type": contentType,
    });
    fs.createReadStream(filePath, { start, end }).pipe(res);
    return undefined;
  }

  res.writeHead(200, {
    "Content-Length": stat.size,
    "Content-Type": contentType,
  });
  fs.createReadStream(filePath).pipe(res);
  return undefined;
}

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const session = await requireOwnerSession(req, res);
  if (!session) return;
  loadEnvConfig(process.cwd());

  const store = createVideoJobStore();

  try {
    if (req.method === "GET") {
      if (String(req.query?.action || "") === "stream") {
        const videoPath = typeof req.query?.videoPath === "string" ? req.query.videoPath : "";
        const resolved = resolveAllowedVideoPath(videoPath, { tenantId: session.tenantId, isOwner: true });
        if (!resolved || !fs.existsSync(resolved)) {
          return res.status(404).json({ ok: false, error: "Video file not found." });
        }
        return streamVideoFile(req, res, resolved);
      }

      const listing = readListingFromQuery(req.query || {});
      const listingKey = makeListingKey(listing);
      const videos = listVideosForListing(listing, { tenantId: session.tenantId, isOwner: true });
      const latestJob = listingKey ? await store.getLatestForListing(session.tenantId, listingKey, listing) : null;
      return res.status(200).json({
        ok: true,
        listingKey,
        confirmPhrase: SEND_VIDEO_CONFIRM,
        videos,
        job: presentJob(latestJob),
        rulesStatus: statusConfig,
      });
    }

    const body = req.body && typeof req.body === "object" ? req.body : {};
    const action = String(body.action || "preview");
    const listing = readListingFromBody(body.listing);

    if (action === "preview") {
      const result = await previewListingVideo({
        listing,
        videoPath: body.videoPath,
        tenantId: session.tenantId,
        isOwner: true,
      });
      return res.status(result.ok ? 200 : result.code === "blocked_item" ? 403 : 400).json(result);
    }

    if (action === "send") {
      const rawApproval = body.approval && typeof body.approval === "object" ? body.approval : {};
      if (!rawApproval.approvalToken) {
        return res.status(400).json({
          ok: false,
          code: "approval_required",
          error: "Watch and approve this video first before sending.",
        });
      }
      const approval = {
        approved: rawApproval.approved === true,
        confirm: rawApproval.confirm,
        approvedBy: session.userId || "owner",
        approvedTenantId: session.tenantId,
        approvedAt: rawApproval.approvedAt,
        approvedListingKey: rawApproval.approvedListingKey,
        approvedListingId: rawApproval.approvedListingId,
        approvedSku: rawApproval.approvedSku,
        approvedOfferId: rawApproval.approvedOfferId,
        approvedVideoSha256: rawApproval.approvedVideoSha256,
        approvalNonce: rawApproval.approvalNonce,
        approvalToken: rawApproval.approvalToken,
      };
      const result = await sendVideoToEbayListing({
        tenantId: session.tenantId,
        listing,
        videoPath: body.videoPath,
        approval,
        isOwner: true,
        store,
        maxPollAttempts: 2,
        pollDelayMs: 2000,
      });
      const status = result.ok
        ? 200
        : result.code === "blocked_item" || result.code === "missing_permission"
          ? 403
          : result.code === "job_already_running"
            ? 409
            : result.code === "approval_required" ||
                result.code === "listing_sold_or_ended" ||
                result.code === "unsupported_listing_type" ||
                result.code === "video_not_eligible" ||
                result.code === "fake_video_file" ||
                result.code === "video_too_large"
              ? 400
              : 502;
      return res.status(status).json(result);
    }

    if (action === "poll") {
      const result = await pollEbayListingVideoJob({
        tenantId: session.tenantId,
        listing,
        idempotencyKey: body.idempotencyKey ? String(body.idempotencyKey) : undefined,
        store,
      });
      const status = result.ok
        ? 200
        : result.code === "missing_permission"
          ? 403
          : result.code === "job_not_found"
            ? 404
            : 400;
      return res.status(status).json(result);
    }

    if (action === "draft_preview") {
      const draftId = body.draftId ? String(body.draftId).trim() : "";
      if (!draftId) {
        return res.status(400).json({ ok: false, code: "missing_draft_id", error: "Choose a video draft first." });
      }
      const listingOverride = body.listing && typeof body.listing === "object" ? listing : null;
      const result = await previewVideoDraftForEbay({
        draftId,
        tenantId: session.tenantId,
        listingOverride,
        isOwner: true,
      });
      const status = result.ok
        ? 200
        : result.code === "blocked_item" || result.code === "forbidden_draft"
          ? 403
          : result.code === "draft_not_found"
            ? 404
            : 400;
      return res.status(status).json(result);
    }

    if (action === "draft_send") {
      const draftId = body.draftId ? String(body.draftId).trim() : "";
      if (!draftId) {
        return res.status(400).json({ ok: false, code: "missing_draft_id", error: "Choose a video draft first." });
      }
      const rawApproval = body.approval && typeof body.approval === "object" ? body.approval : {};
      if (!rawApproval.approvalToken) {
        return res.status(400).json({
          ok: false,
          code: "approval_required",
          error: "Check the eBay video rules and approve this draft first before sending to eBay.",
        });
      }
      const approval = {
        approved: rawApproval.approved === true,
        confirm: rawApproval.confirm,
        approvedBy: session.userId || "owner",
        approvedTenantId: session.tenantId,
        approvedAt: rawApproval.approvedAt,
        approvedListingKey: rawApproval.approvedListingKey,
        approvedListingId: rawApproval.approvedListingId,
        approvedSku: rawApproval.approvedSku,
        approvedOfferId: rawApproval.approvedOfferId,
        approvedVideoSha256: rawApproval.approvedVideoSha256,
        approvalNonce: rawApproval.approvalNonce,
        approvalToken: rawApproval.approvalToken,
      };
      const listingOverride = body.listing && typeof body.listing === "object" ? listing : null;
      const result = await sendVideoDraftToEbay({
        draftId,
        tenantId: session.tenantId,
        listingOverride,
        approval,
        isOwner: true,
        store,
        maxPollAttempts: 2,
        pollDelayMs: 2000,
      });
      const status = result.ok
        ? 200
        : result.code === "blocked_item" || result.code === "missing_permission" || result.code === "forbidden_draft"
          ? 403
          : result.code === "draft_not_found"
            ? 404
            : result.code === "job_already_running"
              ? 409
              : result.code === "approval_required" ||
                  result.code === "draft_not_approved" ||
                  result.code === "roundup_not_allowed" ||
                  result.code === "not_ebay_item" ||
                  result.code === "video_content_not_eligible" ||
                  result.code === "video_file_missing" ||
                  result.code === "listing_sold_or_ended" ||
                  result.code === "unsupported_listing_type" ||
                  result.code === "video_not_eligible" ||
                  result.code === "fake_video_file" ||
                  result.code === "video_too_large"
                ? 400
                : 502;
      return res.status(status).json(result);
    }

    if (action === "draft_poll") {
      const draftId = body.draftId ? String(body.draftId).trim() : "";
      if (!draftId) {
        return res.status(400).json({ ok: false, code: "missing_draft_id", error: "Choose a video draft first." });
      }
      const listingOverride = body.listing && typeof body.listing === "object" ? listing : null;
      const result = await pollVideoDraftEbayStatus({
        draftId,
        tenantId: session.tenantId,
        listingOverride,
        idempotencyKey: body.idempotencyKey ? String(body.idempotencyKey) : undefined,
        store,
      });
      const status = result.ok
        ? 200
        : result.code === "missing_permission" || result.code === "forbidden_draft"
          ? 403
          : result.code === "job_not_found" || result.code === "draft_not_found"
            ? 404
            : 400;
      return res.status(status).json(result);
    }

    return res.status(400).json({ ok: false, error: `Unknown action: ${action}` });
  } catch (err) {
    console.error("[api/channels/ebay/listing-video]", err.message);
    return res.status(err.statusCode || 500).json({
      ok: false,
      code: err.code || "internal_error",
      error: "Could not process the eBay listing video request.",
    });
  }
}
