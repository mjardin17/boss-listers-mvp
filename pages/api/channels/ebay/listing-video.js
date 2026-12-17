// pages/api/channels/ebay/listing-video.js
// Owner session only.
//   GET  -> list commercials already made for this listing + uploaded videos + latest video job status (zero eBay calls).
//   POST -> action:
//     - "preview": dry-run video check + exact approval binding (zero eBay calls).
//     - "send":    requires Josh's explicit yes bound to THIS exact video SHA-256 and THIS exact listing.
//                  Runs official eBay Media API (createVideo -> uploadVideo -> getVideo) and attaches
//                  using the SAME official listing API (Inventory API or Trading API) with before/after diff.
//     - "poll":    checks eBay's processing status for an uploaded video and attaches once LIVE.

const { loadEnvConfig } = require("@next/env");
const { requireOwnerSession } = require("../../../../lib/requireSession");
const {
  SEND_VIDEO_CONFIRM,
  makeListingKey,
  listVideosForListing,
  createVideoJobStore,
  presentJob,
  previewListingVideo,
  sendVideoToEbayListing,
  pollEbayListingVideoJob,
} = require("../../../../lib/ebayListingVideo");
const statusConfig = require("../../../../config/ebay-video-status.json");

export const config = { maxDuration: 300 };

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
      const listing = readListingFromQuery(req.query || {});
      const listingKey = makeListingKey(listing);
      const videos = listVideosForListing(listing);
      const latestJob = listingKey ? await store.getLatestForListing(session.tenantId, listingKey) : null;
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
      });
      return res.status(result.ok ? 200 : result.code === "blocked_item" ? 403 : 400).json(result);
    }

    if (action === "send") {
      const rawApproval = body.approval && typeof body.approval === "object" ? body.approval : {};
      const approval = {
        approved: rawApproval.approved === true,
        confirm: rawApproval.confirm,
        approvedBy: session.userId || "owner",
        approvedAt: rawApproval.approvedAt,
        approvedListingKey: rawApproval.approvedListingKey,
        approvedVideoSha256: rawApproval.approvedVideoSha256,
      };
      const result = await sendVideoToEbayListing({
        tenantId: session.tenantId,
        listing,
        videoPath: body.videoPath,
        approval,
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
            : result.code === "approval_required" || result.code === "listing_sold_or_ended" || result.code === "unsupported_listing_type" || result.code === "video_not_eligible"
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
