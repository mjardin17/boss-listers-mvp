import { buildCrossListDrafts } from "../../../lib/crossListEngine/adaptListing";
// pages/api/buddy/confirm.ts
// POST { action } -> runs ONE confirmed action the buddy proposed.
// Everything is re-checked against the real item here; nothing the browser
// sends is trusted. Live posting goes through the one poster
// (lib/multiPlatformPoster.js) with the standard live confirmation.

import type { NextApiRequest, NextApiResponse } from "next";
import { buildKdpPackage } from "../../../lib/kdp/metadata";
import { persistKdpPackage } from "../../../lib/kdp/repository";
import { normalizePlatforms, POST_PLATFORMS } from "../../../lib/buddy/tools";
import { isPhoneCommandAction } from "../../../lib/assistant/phoneCommand";
import { applyLoungeAction, type LoungeProposal } from "../../../lib/buddy/lounge";
import { addItem, cleanPhotoUrls, getItem, MAX_PHOTOS_PER_ITEM, updateItem, withLog } from "../../../lib/intake/store";
import { combineItems } from "../../../lib/intake/combine";
import {
  approveGroupDraft,
  editGroupTitle,
  editVariationLocation,
  editVariationPrice,
  getGroupDraft,
  getGroupDraftByKey,
  markSplitToSolo,
  removeVariation,
} from "../../../lib/intake/groupDrafts";
import { postDraftToEbay } from "../../../lib/intake/ebayPost";
import { actOnEbayVariation, variationStatus } from "../../../lib/intake/ebayVariationPost";
import { drainAllQueues, runQueue, scheduleWorker } from "../../../lib/intake/pipeline";
import { depsForIntake } from "../../../lib/intake/server";
import { fetchSoldComps } from "../../../lib/compsIntelligence";
import { validMargin } from "../../../lib/buddy/repricing";

const { requireSession } = require("../../../lib/requireSession");
const { findBlockedListing, assertListable } = require("../../../lib/listingGuards");
const { gateTrialAction, recordTrialAction, assertTrialAvailable } = require("../../../lib/trial/trialGate");
const { PLAN_CHOICES } = require("../../../lib/trial/trialPolicy");
const { recordOutcome, recordFailureRule } = require("../../../lib/buddy/memory");
const {
  getStockItem,
  updateStockItem,
  listStock,
  publishToInventory,
  syncToFacebook,
  syncToInstagram,
  listInventory,
} = require("../../../lib/supabaseInventory");
const { ShopifyConnector } = require("../../../lib/channels/apiConnectors");
const { validateOrderUpdate, OUTBOUND_SYNC_SITES } = require("../../../lib/buddy/moneySync");
const { editableFields, photoChanges, stockStage, MAX_PHOTOS } = require("../../../lib/stockList");
const { act: stockAct } = require("../../../lib/stockActions");
const { ebayItemSetup } = require("../../../lib/itemPriceSearch");
const { saveDraft: saveVariationDraft, deleteDraft: deleteVariationDraft, createDraftsDb, isHandGrouped } = require("../../../lib/variationDrafts");
const { MultiPlatformPoster } = require("../../../lib/multiPlatformPoster");
const { postSavedProduct } = require("../../../lib/postSavedProduct");
const { LIVE_CONFIRM } = require("../../../lib/liveConfirm");
const { createClient } = require("@supabase/supabase-js");
const { requireOwnerSession } = require("../../../lib/requireSession");
const { postVideoByUrl, itemPostCaption, PUBLISH_CONFIRM } = require("../../../lib/socialMediaPosters");
const { makeCommercial } = require("../../../lib/commercialMaker");
const { resolveVideoAddress } = require("../../../lib/commercialFiles");
const { uploadPublicImage } = require("../../../lib/supabaseStorage");
const { getTikTokAccessToken } = require("../../../lib/tiktokAccount");
const { getProductForCommercial } = require("../../../lib/supabaseInventory");
const { buildLowContentBook } = require("../../../lib/kdp/bookEngine");
const { completeListing } = require("../../../lib/buddy/photo");
const { getDraft: getVideoDraft, updateDraftStatus: updateVideoDraftStatus } = require("../../../lib/videoDraft");
const { postDraft: postShelflineDraft, loadStoredSettingsIntoEnv: loadShelflineSettings } = require("../../../lib/shelflineClient");
const {
  SEND_VIDEO_CONFIRM,
  createVideoJobStore,
  previewListingVideo,
  sendVideoToEbayListing,
  previewVideoDraftForEbay,
  sendVideoDraftToEbay,
} = require("../../../lib/ebayListingVideo");
const pinterestTenant = require("../../../lib/pinterestTenant");
const supabaseCredentials = require("../../../lib/supabaseCredentials");
const {
  DISCONNECTABLE_MARKETPLACES,
  DISCONNECTABLE_SOCIALS,
} = require("../../../lib/buddy/accounts");

const SKU_RULE = /^[A-Za-z0-9._-]{1,80}$/;
const ALLOWED_UPLOAD_MIMES = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp"]);
const DATA_URL_PHOTO_RE = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/;
const MAX_UPLOAD_PHOTO_BYTES = 8 * 1024 * 1024;
const BULK_CHUNK_SIZE = 20;
const poster = new MultiPlatformPoster();
export const config = { api: { bodyParser: { sizeLimit: "12mb" } }, maxDuration: 300 };

function parseConfirmUpload(reqBody: any, action: any): {
  ok: true;
  hasImage: boolean;
  dataUrl?: string;
  buffer?: Buffer;
  mediaType?: string;
  filename?: string;
} | { ok: false; error: string } {
  const rawDataUrl =
    (typeof reqBody?.photoDataUrl === "string" && reqBody.photoDataUrl.trim()) ||
    (typeof action?.photoDataUrl === "string" && action.photoDataUrl.trim()) ||
    "";
  const rawFilename = String(reqBody?.imageFilename || action?.imageFilename || "photo.jpg")
    .replace(/[^A-Za-z0-9._-]/g, "_")
    .slice(0, 80);
  if (rawDataUrl) {
    const match = DATA_URL_PHOTO_RE.exec(rawDataUrl);
    if (!match) return { ok: false, error: "Photo must be a JPEG, PNG or WebP image." };
    const buffer = Buffer.from(match[2], "base64");
    if (!buffer.length || buffer.length > MAX_UPLOAD_PHOTO_BYTES) {
      return { ok: false, error: "Photo is too large (8 MB at most)." };
    }
    return { ok: true, hasImage: true, dataUrl: rawDataUrl, buffer, mediaType: match[1], filename: rawFilename };
  }
  const rawBase64 =
    (typeof reqBody?.imageBase64 === "string" && reqBody.imageBase64.trim()) ||
    (typeof action?.imageBase64 === "string" && action.imageBase64.trim()) ||
    "";
  if (rawBase64) {
    const rawMime = String(reqBody?.imageMediaType || action?.imageMediaType || "image/jpeg").toLowerCase();
    if (!ALLOWED_UPLOAD_MIMES.has(rawMime)) {
      return { ok: false, error: "Photo must be a JPEG, PNG or WebP." };
    }
    const cleanB64 = rawBase64.includes(",") ? rawBase64.split(",")[1] : rawBase64;
    if (!cleanB64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleanB64)) {
      return { ok: false, error: "imageBase64 is not valid base64." };
    }
    const buffer = Buffer.from(cleanB64, "base64");
    if (!buffer.length || buffer.length > MAX_UPLOAD_PHOTO_BYTES) {
      return { ok: false, error: "Photo is empty or exceeds 8 MB." };
    }
    const mediaType = rawMime === "image/jpg" ? "image/jpeg" : rawMime;
    return {
      ok: true,
      hasImage: true,
      dataUrl: `data:${mediaType};base64,${cleanB64}`,
      buffer,
      mediaType,
      filename: rawFilename,
    };
  }
  return { ok: true, hasImage: false };
}

/** The tenant's saved minimum margin, or null when none is configured. */
async function savedMargin(tenantId: string): Promise<number | null> {
  try {
    const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
    const { data, error } = await db
      .from("pricing_settings")
      .select("margin_pct")
      .eq("tenant_id", tenantId)
      .maybeSingle();
    if (error) return null;
    const pct = data ? Number(data.margin_pct) : null;
    return validMargin(pct) ? pct : null;
  } catch {
    return null;
  }
}

/** Fresh sold comps for a title; unavailable comps never block honesty. */
async function soldCompsFor(query: string, stage: string) {
  try {
    return await fetchSoldComps({ query, source: "buddy_photo_confirm", stage });
  } catch {
    return null;
  }
}
function promotionDb() {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY)
    throw new Error("Promotion logging is not configured.");
  return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
}
async function claimDailyPromotion(tenantId: string, kind: string, sku: string) {
  const date = new Date().toISOString().slice(0, 10);
  const { data, error } = await promotionDb()
    .from("store_promotion_runs")
    .insert({ tenant_id: tenantId, run_date: date, kind, sku, status: "processing" })
    .select("id")
    .single();
  if (error) {
    if (error.code === "23505") return { ok: false, date };
    throw error;
  }
  return { ok: true, date, id: data.id };
}
async function finishPromotion(tenantId: string, id: string, status: string, results: any) {
  await promotionDb()
    .from("store_promotion_runs")
    .update({ status, results })
    .eq("tenant_id", tenantId)
    .eq("id", id);
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return;
  const action = req.body?.action;
  const { postLoungeActivity } = require("../../../lib/buddy/loungeActivity");
  // A saved card can be open on two screens. It runs once, whoever taps first.
  const { claimCard, finishCard } = require("../../../lib/buddy/chatStore");
  const { scrubChat } = require("../../../lib/buddy/chatScrub");
  const cardId = typeof req.body?.cardId === "string" ? req.body.cardId.slice(0, 80) : "";
  if (cardId) {
    let claim;
    try { claim = claimCard(session.tenantId, cardId); } catch { claim = { ok: false, error: "The saved cards could not be read, so I did not run this one. Nothing changed. Check the PC's data folder." }; }
    if (!claim.ok) return res.status(409).json({ ok: false, error: claim.error });
  }
  const origJson = res.json.bind(res);
  let reportedToLounge = false;
  let savedCard = false;
  res.json = ((body: any) => {
    if (!reportedToLounge && action?.type) {
      reportedToLounge = true;
      const ok = res.statusCode < 400 && body?.ok !== false;
      void postLoungeActivity({
        source: "bosslisters-buddy",
        kind: "buddy_confirm",
        title: `Buddy confirm: ${String(action.type)}${action.sku ? ` (${action.sku})` : ""}`,
        text: scrubChat(body?.message || body?.error || action.summary || (ok ? "Confirmed and ran." : "Confirm failed."), 600),
        outcome: ok ? "worked" : "failed",
        link: "/buddy-live",
      });
    }
    if (cardId && !savedCard) {
      savedCard = true;
      try { finishCard(session.tenantId, cardId, { ok: res.statusCode < 400 && body?.ok !== false, result: body?.message || body?.error }); } catch (error: any) { console.error("[buddy-confirm] result not saved:", error?.message); }
    }
    return origJson(body);
  }) as any;
  if (
    req.body?.commandMode === true &&
    !isPhoneCommandAction(action?.type) &&
    !["store_edit", "store_request"].includes(action?.type)
  ) {
    return res
      .status(403)
      .json({
        ok: false,
        error: "Command can only confirm private Lounge or price changes. Selling-site posts are disabled.",
      });
  }
  if (action?.source === "cross_gap" && action.type === "post_listing") {
    const owner = await requireOwnerSession(req, res);
    if (!owner) return;
    const { confirmGap } = require("../../../lib/buddy/listingReview");
    const { localDateKey } = require("../../../lib/readOnlyFeed");
    const today = localDateKey(new Date(), process.env.MORNING_RUN_TIMEZONE || "America/New_York");
    try {
      const result = await confirmGap(
        promotionDb(),
        owner.tenantId,
        action,
        buildCrossListDrafts,
        async (item: any, platform: string) => {
          const { json }: any = await postSavedProduct({
            tenantId: owner.tenantId,
            poster,
            loadProduct: async () => item,
            body: { productSKU: item.sku, platforms: [platform], confirmLive: LIVE_CONFIRM },
          });
          return json.results?.[platform];
        },
        today,
      );
      if (!result)
        return res
          .status(409)
          .json({
            ok: false,
            error: "Draft expired, changed, or already attempted. Check the listing before posting.",
          });
      return res.json({
        ok: true,
        message: result.savedDraft
          ? "Saved to approved drafts. Nothing was posted."
          : `Posted to ${action.platforms[0]}.`,
      });
    } catch {
      return res
        .status(502)
        .json({ ok: false, error: "Publication not confirmed. Check the channel before trying again." });
    }
  }
  if (action?.type === "pricing_decision" || action?.type === "ads_decision") {
    const owner = await requireOwnerSession(req, res);
    if (!owner) return;
    try {
      const service =
        action.type === "pricing_decision"
          ? require("../../../lib/buddy/pricingReview").pricing(owner.tenantId)
          : require("../../../lib/ads/service").service(owner.tenantId);
      const result = await service.decide(action.id, action.decision);
      return res.json({ ok: true, ...result });
    } catch {
      return res
        .status(409)
        .json({
          ok: false,
          error:
            action.type === "pricing_decision"
              ? "Review the current proposal, stock, price and margin floor."
              : "Check the current proposal, budget, live configuration and platform status before retrying.",
        });
    }
  }
  if (action?.type === "shipping_decision" || action?.type === "bundle_decision") {
    const owner = await requireOwnerSession(req, res);
    if (!owner) return;
    if (!["approve", "decline"].includes(action.decision) || typeof action.id !== "string") {
      return res.status(400).json({ ok: false, error: "Nothing to decide." });
    }
    try {
      const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
      const today = require("../../../lib/readOnlyFeed").localDateKey(
        new Date(),
        process.env.MORNING_RUN_TIMEZONE || "America/New_York",
      );
      if (action.type === "shipping_decision") {
        if (action.decision === "approve") {
          // The owner's tap IS the purchase authorization: buy the chosen
          // Shippo rate, upload tracking to eBay, record the label cost.
          const api = new (require("../../../lib/channels/apiConnectors").EbayConnector)();
          const token = await api._getAccessToken(owner.tenantId);
          const outcome = await require("../../../lib/buddy/labelBuyer").approveAndBuy(
            db,
            owner.tenantId,
            today,
            action.id,
            {
              token,
              request: fetch,
            },
          );
          return res.json({ ok: outcome.state === "purchased", ...outcome, message: outcome.message });
        }
        const { decide } = require("../../../lib/buddy/shippingSaver");
        const result = await decide(db, owner.tenantId, today, action.id, false);
        return res.json({ ok: true, ...result, message: "Plan declined. Nothing was bought." });
      }
      const { decide } = require("../../../lib/buddy/bundleOffers");
      const api = new (require("../../../lib/channels/apiConnectors").EbayConnector)();
      const token = await api._getAccessToken(owner.tenantId);
      const result = await decide(db, owner.tenantId, today, action.id, action.decision, {
        token,
        request: fetch,
      });
      return res.json({
        ok: result.state !== "failed",
        ...result,
        message:
          result.state === "sent"
            ? `Offer sent to the interested buyers of eBay listing ${result.offers?.[0]?.offerId || ""}.`
            : result.state === "declined"
              ? "Offer declined. Nothing was sent."
              : result.error || "The eBay send did not go through.",
      });
    } catch {
      return res
        .status(409)
        .json({ ok: false, error: "Review the stored proposal, connection and margin before retrying." });
    }
  }
  if (action?.type === "photo_listing") {
    const draft = action?.draft || {};
    const sku = String(draft.sku || "");
    const title = String(draft.title || "").trim();
    if (!SKU_RULE.test(sku) || !title || title.length > 80) {
      return res.status(400).json({ ok: false, error: "The photo draft is missing a usable SKU or title." });
    }
    const imageBase64 = typeof req.body?.imageBase64 === "string" ? req.body.imageBase64 : "";
    const bytes = Buffer.from(imageBase64, "base64");
    if (!bytes.length || bytes.length > 6 * 1024 * 1024) {
      return res.status(400).json({ ok: false, error: "Reattach the photo; it must be under 6 MB." });
    }
    const fields = action?.fields && typeof action.fields === "object" ? action.fields : {};
    // A blank cost must stay null; Number(null) is 0 and would fake a zero-cost floor.
    const cost = action?.cost == null || action.cost === "" ? null : Number(action.cost);
    const marginPct = await savedMargin(session.tenantId);
    if (marginPct != null && (cost == null || !Number.isFinite(cost) || cost < 0)) {
      return res
        .status(409)
        .json({ ok: false, error: `Add what the item cost you so the ${marginPct}% margin floor can hold.` });
    }
    try {
      const comps = await soldCompsFor(title, "photo_listing");
      const listing = completeListing({
        draft: { ...draft, sku, title },
        fields,
        comps,
        marginPct,
        cost: cost != null && Number.isFinite(cost) && cost >= 0 ? cost : null,
      });
      if (!(listing.price > 0)) {
        return res
          .status(409)
          .json({
            ok: false,
            error:
              listing.reason || "No sold comps and no cost, so there is no safe price. Nothing was saved.",
          });
      }
      await publishToInventory(
        {
          sku,
          title,
          description: draft.description || title,
          price: listing.price,
          quantity: 1,
          condition: draft.condition || "",
          category: draft.category || "",
          cardDetails: draft.cardDetails,
          imageBase64,
          imageMediaType:
            typeof req.body?.imageMediaType === "string" ? req.body.imageMediaType : "image/jpeg",
          imageFilename: "photo.jpg",
        },
        session.tenantId,
      );
      const item = await getStockItem(session.tenantId, sku);
      const { status, json } = await postSavedProduct({
        tenantId: session.tenantId,
        body: { productSKU: sku, platforms: [...POST_PLATFORMS], confirmLive: LIVE_CONFIRM },
        poster,
        loadProduct: async () => item,
      });
      const results = json.results || {};
      const lines = Object.entries(results).map(
        ([p, r]: [string, any]) => `${p}: ${r?.success ? "live" : r?.error || "did not post"}`,
      );
      return res.status(status).json({
        ...json,
        listing: { price: listing.price, floor: listing.floor, reason: listing.reason },
        channelDrafts: require("../../../lib/crossListEngine/adaptListing").buildCrossListDrafts(
          listing.crossListInput,
        ),
        message: `Saved ${sku} at $${Number(listing.price).toFixed(2)}. ${listing.reason} Channels: ${lines.join("; ") || "none attempted"}.`,
      });
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : "";
      return res
        .status(502)
        .json({
          ok: false,
          error:
            detail.startsWith("publishToInventory") || detail.includes("SKU")
              ? detail
              : "The photo listing did not save. Nothing was posted.",
        });
    }
  }
  if (action?.type === "kdp_book_draft") {
    const owner = await requireOwnerSession(req, res);
    if (!owner) return;
    const kinds = ["ornament_checklist", "diecast_checklist", "reseller_logbook", "inventory_tracker"];
    if (!kinds.includes(action.kind))
      return res.status(400).json({ ok: false, error: "Choose a supported low-content book type." });
    try {
      const inventory = await listStock(owner.tenantId);
      const source = inventory
        .filter((p: any) => p.status === "active" && p.published === true)
        .map((p: any) => ({
          title: p.title,
          sku: p.sku,
          category: p.category,
          condition: p.condition,
          quantity: p.quantity,
        }));
      const draft = buildLowContentBook(action.kind, source);
      const trimSize: "6x9" | "8.5x11" = action.trimSize === "8.5x11" ? "8.5x11" : "6x9";
      const input = {
        author: { penName: "Jardins Outpost" },
        book: {
          title: draft.title,
          subtitle: draft.subtitle,
          language: "en",
          genre: "Nonfiction",
          audience: "Collectors and resellers",
          manuscript: draft.manuscript,
          trimSize,
        },
      };
      const pkg = buildKdpPackage(input);
      pkg.metadata.keywords = draft.keywords;
      pkg.metadata.descriptionPlain = draft.description;
      pkg.metadata.descriptionHtml = `<p>${draft.description}</p>`;
      const persisted = await persistKdpPackage(owner.userId, pkg, { reviewDraft: true });
      return res
        .status(persisted ? 200 : 503)
        .json({
          ok: Boolean(persisted),
          draftStatus: "review_draft",
          uploadToKdp: false,
          persisted,
          metadata: pkg.metadata,
          input: pkg.input,
          error: persisted
            ? undefined
            : "KDP draft storage is unavailable; configure Supabase KDP tables and service credentials.",
        });
    } catch (error: any) {
      return res.status(500).json({ ok: false, error: error.message || "Could not save the KDP draft." });
    }
  }
  if (action?.type === "daily_social_post") {
    const owner = await requireOwnerSession(req, res);
    if (!owner) return;
    const sku = String(action.sku || "");
    if (!SKU_RULE.test(sku)) return res.status(400).json({ ok: false, error: "Choose a real store SKU." });
    try {
      const item = await getStockItem(owner.tenantId, sku);
      const imageUrl = [item?.image_url, ...(Array.isArray(item?.image_urls) ? item.image_urls : [])].find(
        (value: any) => /^https:\/\//i.test(String(value || "")),
      );
      if (
        !item ||
        item.status !== "active" ||
        item.published !== true ||
        Number(item.quantity) <= 0 ||
        !imageUrl
      )
        return res
          .status(409)
          .json({
            ok: false,
            error: "This product is no longer active, published, in stock, and photo-ready.",
          });
      const expected = action.expected || {};
      if (
        (expected.title && expected.title !== item.title) ||
        (expected.price != null && Number(expected.price) !== Number(item.price)) ||
        (expected.imageUrl && expected.imageUrl !== imageUrl) ||
        (expected.slug && expected.slug !== (item.slug || "")) ||
        (expected.shipping_cost !== undefined &&
          Number(expected.shipping_cost ?? 0) !== Number(item.shipping_cost ?? 0))
      )
        return res
          .status(409)
          .json({
            ok: false,
            error:
              "This listing changed after the draft. Refresh Morning Run and review the updated content.",
          });
      const ads = require("../../../lib/ads/service").service(owner.tenantId);
      const { status, results } = await ads.postDaily({ ...item, image_url: imageUrl });
      if (status === "duplicate")
        return res.status(409).json({ ok: false, error: "A daily social post was already attempted today." });
      const message = Object.entries(results)
        .map(([platform, value]: [string, any]) => `${platform}: ${value.success ? "posted" : "not posted"}`)
        .join("; ");
      return res.status(200).json({ ok: status !== "failed", results, message });
    } catch (error: any) {
      return res
        .status(502)
        .json({
          ok: false,
          error: error.message || "Daily social post failed. No other platform was changed.",
        });
    }
  }
  if (action?.type === "tiktok_inbox_short") {
    const owner = await requireOwnerSession(req, res);
    if (!owner) return;
    const sku = String(action.sku || "");
    if (!SKU_RULE.test(sku)) return res.status(400).json({ ok: false, error: "Choose a real store SKU." });
    let claim: any;
    try {
      const item = await getStockItem(owner.tenantId, sku);
      if (!item || item.status !== "active" || item.published !== true || Number(item.quantity) <= 0)
        return res
          .status(409)
          .json({ ok: false, error: "This product is no longer active, published and in stock." });
      claim = await claimDailyPromotion(owner.tenantId, "tiktok_short", sku);
      if (!claim.ok)
        return res
          .status(409)
          .json({ ok: false, error: `A TikTok Short upload was already attempted for ${claim.date}.` });
      const token = await getTikTokAccessToken(owner.userId);
      if (!token) throw new Error("TikTok is not connected for this account. Connect TikTok first.");
      const source = await getProductForCommercial(owner.tenantId, sku);
      const made = await makeCommercial(source);
      if (!made?.ok) throw new Error(made?.error || "The existing video maker could not create a Short.");
      const video = await resolveVideoAddress(
        { commercial: made.name },
        { live: true, upload: uploadPublicImage },
      );
      if (!video?.ok) throw new Error(video?.error || "The finished video could not be prepared for TikTok.");
      const caption = itemPostCaption(item, "https://jardinsoutpost.pages.dev", {
        source: "tiktok",
        campaign: `short-${claim.date}`,
      });
      const result = await postVideoByUrl(
        "tiktok",
        { videoUrl: video.videoUrl, caption, tiktok: { mode: "draft" } },
        { live: true, confirm: PUBLISH_CONFIRM, tiktokAccessToken: token },
      );
      await finishPromotion(owner.tenantId, claim.id, result.success ? "success" : "failed", result);
      return res
        .status(result.success ? 200 : 502)
        .json({
          ok: result.success,
          result,
          message: result.success
            ? `Short uploaded to your TikTok Inbox. TikTok's existing Inbox-upload flow does not set the caption, so paste this tracked store caption before publishing:\n${caption}`
            : result.error || "TikTok did not accept the inbox upload.",
        });
    } catch (error: any) {
      if (claim?.id)
        await finishPromotion(owner.tenantId, claim.id, "failed", {
          error: String(error.message || error),
        }).catch(() => {});
      return res.status(502).json({ ok: false, error: error.message || "TikTok Short upload failed." });
    }
  }
  if (action?.type === "store_request") {
    const text = String(action.requestText || "").trim();
    if (text.length < 3 || text.length > 2000)
      return res.status(400).json({ ok: false, error: "The request must be 3–2,000 characters." });
    try {
      if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY)
        return res.status(503).json({ ok: false, error: "Store request storage is not configured." });
      const client = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
      const { error } = await client
        .from("store_change_requests")
        .insert({ tenant_id: session.tenantId, request_text: text });
      if (error) throw error;
      return res
        .status(200)
        .json({ ok: true, message: "Saved in the Lovable request list. It was not sent to Lovable." });
    } catch {
      return res
        .status(500)
        .json({ ok: false, error: "The request was not saved. Nothing was sent to Lovable." });
    }
  }
  if (action?.type === "store_edit") {
    const sku = String(action.sku || "");
    if (!SKU_RULE.test(sku))
      return res.status(400).json({ ok: false, error: "A valid store item is required." });
    const allowed = ["published", "featured", "on_sale", "price", "description"];
    const entries = Object.entries(action.changes || {});
    if (!entries.length || entries.some(([key]) => !allowed.includes(key)))
      return res.status(400).json({ ok: false, error: "Unsupported store change." });
    const changes: any = {};
    for (const [key, value] of entries) {
      if (["published", "featured", "on_sale"].includes(key)) {
        if (typeof value !== "boolean")
          return res.status(400).json({ ok: false, error: `${key} must be true or false.` });
        changes[key] = value;
      } else if (key === "price") {
        const n = Number(value);
        if (!Number.isFinite(n) || n < 0)
          return res.status(400).json({ ok: false, error: "Price must be nonnegative." });
        changes.price = Math.round(n * 100) / 100;
      } else if (key === "description") {
        if (typeof value !== "string" || value.length > 5000)
          return res.status(400).json({ ok: false, error: "Description must be up to 5,000 characters." });
        changes.description = value;
      }
    }
    try {
      const item = await getStockItem(session.tenantId, sku);
      if (!item) return res.status(404).json({ ok: false, error: "Store item not found." });
      const updated = await updateStockItem(session.tenantId, sku, changes, item.updated_at);
      if (!updated)
        return res
          .status(409)
          .json({ ok: false, error: "The item changed while you were confirming. Ask Buddy to refresh." });
      return res
        .status(200)
        .json({ ok: true, message: `Saved ${Object.keys(changes).join(", ")} for ${updated.title}.` });
    } catch {
      return res
        .status(500)
        .json({ ok: false, error: "Store change did not save. Nothing else was changed." });
    }
  }
  if (action?.type === "set_parcel") {
    const owner = await requireOwnerSession(req, res);
    if (!owner) return;
    const sku = String(action.sku || "");
    if (!SKU_RULE.test(sku))
      return res.status(400).json({ ok: false, error: "A valid item SKU is required." });
    const changes: Record<string, number> = {};
    const num = (key: string, low: number, high: number, column: string) => {
      if (action[key] == null) return;
      const n = Number(action[key]);
      if (!Number.isFinite(n) || n < low || n > high)
        throw new Error(`${column} must be between ${low} and ${high}.`);
      changes[column] = Math.round(n * 100) / 100;
    };
    try {
      num("weightLb", 0.01, 150, "weight_lb");
      num("lengthIn", 0.25, 108, "length_in");
      num("widthIn", 0.25, 108, "width_in");
      num("heightIn", 0.25, 108, "height_in");
    } catch (error: any) {
      return res.status(400).json({ ok: false, error: error?.message || "Unusable parcel numbers." });
    }
    if (!Object.keys(changes).length)
      return res.status(400).json({ ok: false, error: "Give a weight and the box size in inches." });
    try {
      const item = await getStockItem(owner.tenantId, sku);
      if (!item) return res.status(404).json({ ok: false, error: "No saved item with that SKU." });
      const updated = await updateStockItem(owner.tenantId, sku, changes, item.updated_at);
      if (!updated)
        return res
          .status(409)
          .json({ ok: false, error: "The item changed while you were confirming. Ask Buddy again." });
      const shown = [
        changes.weight_lb != null ? `${changes.weight_lb} lb` : null,
        changes.length_in != null
          ? `${changes.length_in}×${changes.width_in ?? item.width_in}×${changes.height_in ?? item.height_in} in`
          : null,
      ]
        .filter(Boolean)
        .join(", ");
      return res
        .status(200)
        .json({
          ok: true,
          message: `Saved parcel for ${updated.title || sku}: ${shown}. The next morning run will price it with Shippo.`,
        });
    } catch {
      return res.status(500).json({ ok: false, error: "The parcel did not save. Nothing else changed." });
    }
  }
  if (action?.type === "set_label_cap") {
    const owner = await requireOwnerSession(req, res);
    if (!owner) return;
    const amount = Number(action.amountUsd);
    if (!Number.isFinite(amount) || amount < 0 || amount > 10000)
      return res
        .status(400)
        .json({ ok: false, error: "The cap must be between 0 and 10000 dollars (0 removes the cap)." });
    try {
      const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
      const { error } = await db
        .from("shipping_settings")
        .upsert(
          {
            tenant_id: owner.tenantId,
            daily_label_cap: amount > 0 ? Math.round(amount * 100) / 100 : null,
            updated_at: new Date().toISOString(),
          },
          { onConflict: "tenant_id" },
        );
      if (error) throw error;
      return res.status(200).json({
        ok: true,
        message:
          amount > 0
            ? `Daily label cap set to $${amount.toFixed(2)}. Approvals stop when today's bought labels would pass it; nothing is bought without your yes.`
            : "Daily label cap removed. Approvals buy again without a spend limit.",
      });
    } catch {
      return res.status(500).json({ ok: false, error: "The cap did not save. Nothing changed." });
    }
  }
  if (action?.type === "render_styleframe") {
    // StyleFrame renders brand-new keyframes under public/styleframes/<sku>/.
    // Re-rendering a preset replaces that preset's previous keyframes, so this
    // waits for Josh's Confirm. The cutout and the original photo are never
    // altered; nothing posts or spends. Same tenant check as the page route.
    const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
    if (!enforceTenantRateLimit(session, res, "styleframe", { max: 20 })) return;
    const { renderStyleframe } = require("../../../lib/styleframeRender");
    try {
      const out = await renderStyleframe({
        cutoutUrl: action.cutoutUrl,
        preset: action.preset,
        renderAction: action.renderAction,
        sku: action.sku,
      });
      const gifNote = action.renderAction === "render_gif" ? " and the 360° turntable GIF" : "";
      return res.status(200).json({
        ok: true,
        preset: out.preset,
        renderAction: out.action,
        sku: out.sku,
        keyframes: out.keyframes,
        gif_url: out.gif_url,
        output_dir: out.output_dir,
        message: `StyleFrame "${out.preset}" keyframes${gifNote} rendered into ${out.output_dir}. Your cutout and the original photo are untouched.`,
      });
    } catch (err: unknown) {
      const e = err as { statusCode?: number; message?: string };
      const status = Number.isInteger(e?.statusCode) ? Number(e?.statusCode) : 500;
      return res.status(status).json({ ok: false, error: status === 500 ? "Styleframes did not render. The original photo is unchanged." : e?.message || "Styleframes did not render." });
    }
  }
  if (action?.type === "lounge_action") {
    const id = String(action.intakeId || "");
    const allowed = ["approve", "reject", "move", "price"];
    if (!id || !allowed.includes(action.operation))
      return res.status(400).json({ ok: false, error: "Nothing to confirm." });
    try {
      const item = getItem(session.tenantId, id);
      const result = applyLoungeAction(item, action as LoungeProposal, (change) =>
        updateItem(session.tenantId, id, () => change),
      );
      let message = result.message;
      if (result.ok && action.operation === "approve" && item && item.stage !== "review") {
        const intakeDeps = await depsForIntake();
        intakeDeps.allowPaid = false;
        await runQueue(session.tenantId, [id], intakeDeps, 6);
      }
      if (result.ok && action.operation === "price" && item?.sku) {
        try {
          const updatedItem = getItem(session.tenantId, id);
          if (updatedItem) await (await depsForIntake()).saveDraft(session.tenantId, updatedItem);
        } catch {
          message += " The Lounge price was saved, but the linked private draft could not be refreshed.";
        }
      }
      return res
        .status(result.ok ? 200 : 409)
        .json({ ok: result.ok, message, error: result.ok ? undefined : message });
    } catch {
      return res
        .status(500)
        .json({ ok: false, error: "That Lounge change did not go through. Nothing was posted." });
    }
  }
  if (action?.type === "lounge_ebay_post") {
    const id = String(action.intakeId || "").trim();
    const check = String(action.check || "").trim();
    if (!id || !check) {
      return res.status(400).json({ ok: false, error: "Preview this draft first before posting to eBay." });
    }
    try {
      const item = getItem(session.tenantId, id);
      if (!item) return res.status(404).json({ ok: false, error: "No such draft." });
      const sku = item.sku || `IN-${item.id.slice(0, 8).toUpperCase()}`;
      if (
        findBlockedListing({
          title: item.draft?.title,
          sku,
          description: item.draft?.description,
          condition: item.draft?.condition,
          metadata: {
            brand: item.draft?.brand,
            category: item.draft?.category,
            card: item.draft?.card,
            specifics: item.draft?.specifics,
          },
        })
      ) {
        return res.status(403).json({ ok: false, error: "This item can't be listed or posted from Boss Listers." });
      }
      if (!item.ebayListing && !(await gateTrialAction(session, res, "publish"))) return;
      const out = await postDraftToEbay(session.tenantId, id, check);
      if (out.posted) {
        await recordTrialAction(session, "publish", out.body.item?.sku || id).catch((err: Error) =>
          console.error("[buddy/confirm lounge_ebay_post] trial count", err.message),
        );
      }
      const listing = out.body.item?.ebayListing;
      const message = out.body.ok
        ? out.posted
          ? `Listed on eBay only: ${listing?.url || listing?.id || id}`
          : `Already listed on eBay: ${listing?.url || listing?.id || id}`
        : out.body.error || "Could not post to eBay.";
      return res.status(out.status).json({ ...out.body, message });
    } catch (err: any) {
      console.error("[buddy/confirm lounge_ebay_post]", err?.message);
      return res
        .status(500)
        .json({ ok: false, error: "Could not finish. Tap Post to eBay again: it checks eBay first and won't list it twice." });
    }
  }
  if (action?.type === "variation_ebay_action") {
    try {
      const operation = action.operation || "post";
      if (operation === "post") {
        const current = await variationStatus(session.tenantId, action);
        if (current.status === 404) return res.status(404).json(current.body);
        if (!current.body.listing?.id && !(await gateTrialAction(session, res, "publish"))) return;
      }
      const out = await actOnEbayVariation(session.tenantId, { ...action, operation, confirm: "CONFIRM" });
      if (out.posted) await recordTrialAction(session, "publish", out.body.listing?.id || action.groupId || action.parentSku).catch((error: Error) => console.error("[buddy/confirm variation] trial count", error.message));
      return res.status(out.status).json({ ...out.body, message: out.body.message || out.body.warning || out.body.error });
    } catch (error: any) {
      console.error("[buddy/confirm variation]", error?.message);
      return res.status(500).json({ ok: false, error: "Could not finish. Check eBay before trying again." });
    }
  }
  if (action?.type === "add_draft_photos") {
    const target = String(action.target || "");
    if (!["stock", "lounge_draft", "intake_new", "intake_bulk"].includes(target)) {
      return res.status(400).json({ ok: false, error: "Unknown photo target." });
    }
    const upload = parseConfirmUpload(req.body, action);
    if (!upload.ok) return res.status(400).json({ ok: false, error: upload.error });
    const urls = cleanPhotoUrls(action.photoUrls || action.photos || []);

    try {
      if (target === "intake_bulk") {
        const sets = Array.isArray(action.photoSets) ? action.photoSets : [];
        const cleaned = sets
          .map((s: any) => cleanPhotoUrls(s?.photoUrls || s?.photos || []))
          .filter((list: string[]) => list.length > 0);
        if (!cleaned.length) {
          return res.status(400).json({ ok: false, error: "Send photoSets with valid https photo URLs." });
        }
        const ids: string[] = [];
        for (let i = 0; i < cleaned.length; i += BULK_CHUNK_SIZE) {
          for (const photos of cleaned.slice(i, i + BULK_CHUNK_SIZE)) {
            const added = addItem(session.tenantId, photos);
            if (added) ids.push(added.id);
          }
          if (i + BULK_CHUNK_SIZE < cleaned.length) {
            await new Promise((resolve) => setTimeout(resolve, 0));
          }
        }
        scheduleWorker();
        void drainAllQueues();
        return res.status(200).json({
          ok: true,
          queued: ids.length,
          ids,
          message: `Added ${ids.length} photo item${ids.length === 1 ? "" : "s"} to the Buddy Lounge queue. Nothing was posted.`,
        });
      }

      if (target === "stock") {
        const owner = await requireOwnerSession(req, res);
        if (!owner) return;
        const sku = String(action.sku || "").trim();
        if (!SKU_RULE.test(sku)) return res.status(400).json({ ok: false, error: "Choose an item." });
        const current = await getStockItem(owner.tenantId, sku);
        if (!current) return res.status(404).json({ ok: false, error: "Item not found." });
        if (findBlockedListing(current)) {
          return res.status(403).json({ ok: false, error: "This item can't be listed or posted from Boss Listers." });
        }
        const stage = stockStage(current);
        if (stage === "listed" || stage === "sold") {
          return res.status(400).json({ ok: false, error: "The photo of a listed item is managed on its selling site." });
        }
        if (upload.hasImage && !urls.length) {
          const out = await stockAct(owner, {
            action: "photo",
            sku,
            photo: upload.dataUrl,
            replace: action.replace === true,
          });
          if (out.error) return res.status(out.status || 400).json({ ok: false, error: out.error });
          return res.status(200).json({
            ok: true,
            item: out.item,
            message: `Saved photo on stock draft “${out.item?.title || sku}”. Nothing was posted.`,
          });
        }
        const uploadedUrls: string[] = [];
        if (upload.hasImage && upload.buffer && upload.mediaType) {
          uploadedUrls.push(
            await uploadPublicImage(upload.buffer, `${Date.now()}-${upload.filename || "photo.jpg"}`, upload.mediaType),
          );
        }
        const incoming = [...uploadedUrls, ...urls];
        if (!incoming.length) return res.status(400).json({ ok: false, error: "Add at least one photo." });
        let working = current;
        let finalChanges: any = null;
        for (let i = 0; i < incoming.length; i += 1) {
          const next = photoChanges(working, incoming[i], { replace: i === 0 && action.replace === true });
          if (!next.ok) return res.status(400).json({ ok: false, error: next.error });
          finalChanges = { ...next.changes, approved_at: null };
          working = { ...working, ...next.changes };
        }
        const saved = await updateStockItem(owner.tenantId, sku, finalChanges, current.updated_at);
        if (!saved) {
          return res.status(409).json({ ok: false, error: "This item changed while you were editing it. Try again." });
        }
        return res.status(200).json({
          ok: true,
          item: saved,
          message: `Added ${incoming.length} photo${incoming.length === 1 ? "" : "s"} to stock draft “${saved.title || sku}”. Nothing was posted.`,
        });
      }

      const uploadedUrls: string[] = [];
      if (upload.hasImage && upload.buffer && upload.mediaType) {
        uploadedUrls.push(
          await uploadPublicImage(upload.buffer, `${Date.now()}-${upload.filename || "photo.jpg"}`, upload.mediaType),
        );
      }
      const incoming = cleanPhotoUrls([...uploadedUrls, ...urls]);
      if (!incoming.length) {
        return res.status(400).json({ ok: false, error: "Add at least one valid photo." });
      }

      if (target === "lounge_draft") {
        const intakeId = String(action.intakeId || "").trim();
        const item = getItem(session.tenantId, intakeId);
        if (!item) return res.status(404).json({ ok: false, error: "No such Lounge draft." });
        if (item.ebayListing) return res.status(409).json({ ok: false, error: "This Lounge draft is already listed on eBay." });
        if (item.status === "rejected") return res.status(409).json({ ok: false, error: "This Lounge draft was rejected." });
        if (
          findBlockedListing({
            title: item.draft?.title,
            sku: item.sku || item.id,
            description: item.draft?.description,
            condition: item.draft?.condition,
            metadata: {
              brand: item.draft?.brand,
              category: item.draft?.category,
              card: item.draft?.card,
              specifics: item.draft?.specifics,
            },
          })
        ) {
          return res.status(403).json({ ok: false, error: "This item can't be listed or posted from Boss Listers." });
        }
        if (item.photos.length + incoming.length > MAX_PHOTOS_PER_ITEM) {
          return res
            .status(400)
            .json({ ok: false, error: `A Lounge draft can hold up to ${MAX_PHOTOS_PER_ITEM} photos.` });
        }
        const merged = cleanPhotoUrls([...item.photos, ...incoming]);
        const next = updateItem(session.tenantId, intakeId, (cur) => ({
          photos: merged,
          log: withLog(cur, "Josh via Buddy", `Added ${incoming.length} photo${incoming.length === 1 ? "" : "s"} to draft.`),
        }));
        return res.status(200).json({
          ok: true,
          item: next,
          message: `Added ${incoming.length} photo${incoming.length === 1 ? "" : "s"} to Lounge draft “${next?.draft?.title || intakeId}”. Nothing was posted.`,
        });
      }

      // target === "intake_new" (/api/intake)
      const added = addItem(session.tenantId, incoming);
      if (!added) return res.status(400).json({ ok: false, error: "Add at least one valid photo." });
      scheduleWorker();
      void drainAllQueues();
      return res.status(200).json({
        ok: true,
        item: added,
        message: `Added 1 item (${added.photos.length} photo${added.photos.length === 1 ? "" : "s"}) to the Buddy Lounge queue. Nothing was posted.`,
      });
    } catch (err: any) {
      console.error("[buddy/confirm add_draft_photos]", err?.message);
      return res.status(502).json({ ok: false, error: err?.message || "Could not save the draft photo(s)." });
    }
  }
  if (action?.type === "draft_edit") {
    const target = String(action.target || "");
    if (target === "stock") {
      const owner = await requireOwnerSession(req, res);
      if (!owner) return;
      const sku = String(action.sku || "").trim();
      if (!SKU_RULE.test(sku)) return res.status(400).json({ ok: false, error: "Choose an item." });
      try {
        const current = await getStockItem(owner.tenantId, sku);
        if (!current) return res.status(404).json({ ok: false, error: "Item not found." });
        const edit = editableFields(current, action.fields || {});
        if (!edit.ok) return res.status(400).json({ ok: false, error: edit.error });
        if (findBlockedListing({ ...current, ...edit.changes })) {
          return res.status(403).json({ ok: false, error: "This item can't be listed or posted from Boss Listers." });
        }
        const out = await stockAct(owner, { action: "update", sku, fields: action.fields || {} });
        if (out.error) return res.status(out.status || 400).json({ ok: false, error: out.error });
        return res.status(200).json({
          ok: true,
          item: out.item,
          message: `Updated stock draft “${out.item?.title || sku}”. Nothing was posted.`,
        });
      } catch (err: any) {
        return res.status(500).json({ ok: false, error: err?.message || "Could not save draft edits." });
      }
    }
    if (target === "lounge") {
      const intakeId = String(action.intakeId || "").trim();
      const item = getItem(session.tenantId, intakeId);
      if (!item) return res.status(404).json({ ok: false, error: "No such Lounge draft." });
      if (item.ebayListing) return res.status(409).json({ ok: false, error: "This Lounge draft is already listed on eBay." });
      if (item.status === "rejected") return res.status(409).json({ ok: false, error: "This Lounge draft was rejected." });
      try {
        const matchItemId = String(action.matchItemId || "").trim();
        if (matchItemId) {
          const picked = action.match && typeof action.match === "object" ? action.match : {};
          const setup = await ebayItemSetup(matchItemId);
          const title = String(setup?.title || picked.title || "").trim().slice(0, 80);
          if (!title) return res.status(400).json({ ok: false, error: "Pick a match first." });
          const specifics: Record<string, string> = setup?.specifics || {};
          const mergedDraft = {
            ...item.draft,
            title,
            category: setup?.category || String(picked.category || "") || item.draft.category || null,
            ebayCategoryId: setup?.categoryId || String(picked.categoryId || "") || item.draft.ebayCategoryId || null,
            condition: setup?.condition ? String(setup.condition).toLowerCase() : item.draft.condition,
            brand: setup?.brand || item.draft.brand || null,
            specifics,
            startedFrom: String(picked.url || "") || null,
          };
          if (
            findBlockedListing({
              title: mergedDraft.title,
              sku: item.sku || item.id,
              description: item.draft?.description,
              condition: mergedDraft.condition,
              metadata: {
                brand: mergedDraft.brand,
                category: mergedDraft.category,
                card: item.draft?.card,
                specifics: mergedDraft.specifics,
              },
            })
          ) {
            return res.status(403).json({ ok: false, error: "This item can't be listed or posted from Boss Listers." });
          }
          const facts = Object.entries(specifics).map(([k, v]) => `${k}: ${v}`).join("\n");
          const next = updateItem(session.tenantId, intakeId, (cur) => {
            const base = String(cur.draft.description || "").split("\n\nItem details:")[0];
            return {
              draft: {
                ...cur.draft,
                ...mergedDraft,
                description: facts ? `${base}\n\nItem details:\n${facts}` : base,
              },
              log: withLog(cur, "Josh via Buddy", `Started from an eBay listing: ${title}`),
            };
          });
          return res.status(200).json({
            ok: true,
            item: next,
            copied: Object.keys(specifics).length,
            message: `Applied eBay match setup to “${title}” (${Object.keys(specifics).length} specifics copied; photos, description, and price untouched). Nothing was posted.`,
          });
        }

        const f = action.fields && typeof action.fields === "object" ? action.fields : {};
        const draftPatch: Record<string, any> = {};
        if (f.title !== undefined) {
          const t = String(f.title || "").trim().slice(0, 80);
          if (!t) return res.status(400).json({ ok: false, error: "The title cannot be empty." });
          draftPatch.title = t;
        }
        if (f.condition !== undefined) draftPatch.condition = String(f.condition ?? "").trim().slice(0, 40) || null;
        if (f.brand !== undefined) draftPatch.brand = String(f.brand ?? "").trim().slice(0, 80) || null;
        if (f.category !== undefined) draftPatch.category = String(f.category ?? "").trim().slice(0, 120) || null;
        if (f.ebayCategoryId !== undefined) {
          const catId = String(f.ebayCategoryId ?? "").trim();
          if (catId && !/^\d{1,20}$/.test(catId)) return res.status(400).json({ ok: false, error: "Invalid eBay category ID." });
          draftPatch.ebayCategoryId = catId || null;
        }
        if (f.description !== undefined) draftPatch.description = String(f.description ?? "").trim().slice(0, 4000);
        if (f.specifics !== undefined) {
          if (!f.specifics || typeof f.specifics !== "object" || Array.isArray(f.specifics)) {
            return res.status(400).json({ ok: false, error: "Specifics must be key/value pairs." });
          }
          const cleanedSpecs: Record<string, string> = {};
          for (const [k, v] of Object.entries(f.specifics).slice(0, 40)) {
            const key = String(k || "").trim().slice(0, 60);
            const val = String(v ?? "").trim().slice(0, 200);
            if (key && val) cleanedSpecs[key] = val;
          }
          draftPatch.specifics = { ...(item.draft.specifics || {}), ...cleanedSpecs };
        }
        let priceChange: number | undefined;
        if (f.price !== undefined) {
          const n = Number(f.price);
          if (!Number.isFinite(n) || n < 0 || n > 10000000) {
            return res.status(400).json({ ok: false, error: "Invalid price." });
          }
          priceChange = Math.round(n * 100) / 100;
        }
        if (!Object.keys(draftPatch).length && priceChange === undefined) {
          return res.status(400).json({ ok: false, error: "Nothing to change." });
        }
        const candidateDraft = { ...item.draft, ...draftPatch };
        if (
          findBlockedListing({
            title: candidateDraft.title,
            sku: item.sku || item.id,
            description: candidateDraft.description,
            condition: candidateDraft.condition,
            metadata: {
              brand: candidateDraft.brand,
              category: candidateDraft.category,
              card: candidateDraft.card,
              specifics: candidateDraft.specifics,
            },
          })
        ) {
          return res.status(403).json({ ok: false, error: "This item can't be listed or posted from Boss Listers." });
        }
        const next = updateItem(session.tenantId, intakeId, (cur) => ({
          draft: { ...cur.draft, ...draftPatch },
          ...(priceChange !== undefined
            ? {
                manualPrice: priceChange,
                price: {
                  suggested: priceChange,
                  basis: cur.price?.basis || "none",
                  note: "Set by Josh in Buddy chat.",
                  grades: cur.price?.grades,
                },
              }
            : {}),
          log: withLog(cur, "Josh via Buddy", `Edited draft (${[...Object.keys(draftPatch), ...(priceChange !== undefined ? ["price"] : [])].join(", ")}).`),
        }));
        if (next && priceChange !== undefined && next.sku) {
          try {
            await (await depsForIntake()).saveDraft(session.tenantId, next);
          } catch {
            // Non-fatal: Lounge private draft price was saved.
          }
        }
        return res.status(200).json({
          ok: true,
          item: next,
          message: `Updated Lounge draft “${next?.draft?.title || intakeId}”. Nothing was posted.`,
        });
      } catch (err: any) {
        return res.status(500).json({ ok: false, error: err?.message || "Could not save Lounge draft edits." });
      }
    }
    return res.status(400).json({ ok: false, error: "Unknown draft edit target." });
  }
  if (action?.type === "combine_lounge_group") {
    const ids: string[] = Array.isArray(action.intakeIds)
      ? [...new Set<string>(action.intakeIds.map((v: unknown) => String(v || "")).filter(Boolean))]
      : [];
    if (ids.length < 2) {
      return res.status(400).json({ ok: false, error: "Pick at least 2 explicitly named drafts to group." });
    }
    const customTitle = typeof action.title === "string" && action.title.trim() ? action.title.trim().slice(0, 80) : "";
    if (customTitle && findBlockedListing({ title: customTitle })) {
      return res.status(403).json({ ok: false, error: "This item can't be listed or posted from Boss Listers." });
    }
    for (const id of ids) {
      const it = getItem(session.tenantId, id);
      if (
        it &&
        findBlockedListing({
          title: it.draft?.title,
          sku: it.sku || it.id,
          description: it.draft?.description,
          condition: it.draft?.condition,
          metadata: {
            brand: it.draft?.brand,
            category: it.draft?.category,
            card: it.draft?.card,
            specifics: it.draft?.specifics,
          },
        })
      ) {
        return res.status(403).json({ ok: false, error: "This item can't be listed or posted from Boss Listers." });
      }
    }
    const out = combineItems(session.tenantId, ids);
    if (!out.ok || !out.draft) {
      return res.status(422).json({ ok: false, error: out.error || "Could not combine drafts." });
    }
    const draft = customTitle ? editGroupTitle(session.tenantId, out.draft.id, customTitle) || out.draft : out.draft;
    return res.status(200).json({
      ok: true,
      draft,
      message: `Grouped ${draft.itemCount} named Lounge drafts into private variation draft “${draft.title}”. Nothing was posted.`,
    });
  }
  if (action?.type === "save_variation_draft") {
    const variations = Array.isArray(action.variations) ? action.variations : [];
    if (variations.length < 2) {
      return res.status(400).json({ ok: false, error: "A variation draft needs at least 2 explicitly named options." });
    }
    try {
      const db = createDraftsDb(session.tenantId);
      const result = await saveVariationDraft(db, {
        parent: { ...(action.parent || {}), handGrouped: true },
        variations,
        buying: action.buying || {},
        ...(Array.isArray(action.sourceSkus) ? { sourceSkus: action.sourceSkus } : {}),
      });
      return res.status(200).json({
        ok: true,
        ...result,
        message: `Saved private variation draft “${action.parent?.title || result.parent_sku}” (${result.options} options). Nothing was posted.`,
      });
    } catch (err: any) {
      const status = err?.statusCode || 500;
      return res.status(status).json({ ok: false, error: err?.message || "Could not save variation draft." });
    }
  }
  if (action?.type === "group_draft_edit") {
    const target = String(action.target || "");
    const operation = String(action.operation || "");
    if (target === "variation_draft" && operation === "deleteVariationDraft") {
      if (req.body?.commandMode === true) {
        return res.status(403).json({ ok: false, error: "Deleting drafts is disabled on Command." });
      }
      const parentSku = String(action.parentSku || "").trim();
      if (!parentSku) return res.status(400).json({ ok: false, error: "Missing parentSku." });
      try {
        const db = createDraftsDb(session.tenantId);
        const result = await deleteVariationDraft(db, parentSku);
        return res.status(200).json({
          ok: true,
          ...result,
          message: `Deleted unpublished variation draft ${parentSku}.`,
        });
      } catch (err: any) {
        return res.status(err?.statusCode || 500).json({ ok: false, error: err?.message || "Could not delete variation draft." });
      }
    }
    if (target === "group_draft") {
      const groupId = String(action.groupId || "").trim();
      const groupKey = String(action.groupKey || "").trim();
      const itemId = String(action.itemId || "").trim();
      const byId = groupId ? getGroupDraft(session.tenantId, groupId) : null;
      const byKey = groupKey ? getGroupDraftByKey(session.tenantId, groupKey) : null;
      if (byId && byKey && byId.id !== byKey.id) return res.status(400).json({ ok: false, error: "Pick the same variation group by id and key." });
      const existing = byId || byKey;
      if (existing?.ebayListing?.id && ["editTitle", "removeVariation", "splitToSolo", "editPrice"].includes(operation)) {
        return res.status(409).json({ ok: false, error: operation === "editPrice" ? "This option is live on eBay. Use the confirmed option edit to change its price." : "This group is already listed on eBay. Nothing was changed." });
      }
      if (operation === "editTitle") {
        const nextTitle = String(action.title || "").trim().slice(0, 80);
        if (!nextTitle) return res.status(400).json({ ok: false, error: "Title cannot be empty." });
        if (findBlockedListing({ title: nextTitle })) {
          return res.status(403).json({ ok: false, error: "This item can't be listed or posted from Boss Listers." });
        }
        const draft = editGroupTitle(session.tenantId, groupId, nextTitle);
        if (!draft) return res.status(404).json({ ok: false, error: "Group draft not found." });
        return res.status(200).json({ ok: true, draft, message: `Renamed variation group draft to “${draft.title}”. Nothing was posted.` });
      }
      if (operation === "removeVariation") {
        const draft = removeVariation(session.tenantId, groupKey, itemId);
        if (!draft) return res.status(404).json({ ok: false, error: "Group draft not found." });
        return res.status(200).json({ ok: true, draft, message: `Removed variation from “${draft.title}”. Nothing was posted.` });
      }
      if (operation === "splitToSolo") {
        const draft = markSplitToSolo(session.tenantId, groupKey, itemId);
        if (!draft) return res.status(404).json({ ok: false, error: "Group draft not found." });
        return res.status(200).json({ ok: true, draft, message: `Marked variation to split to solo in “${draft.title}”. Nothing was posted.` });
      }
      if (operation === "editPrice") {
        const nextPrice = action.price === null || action.price === undefined ? null : Number(action.price);
        if (nextPrice !== null && (!Number.isFinite(nextPrice) || nextPrice < 0 || nextPrice > 10000000)) {
          return res.status(400).json({ ok: false, error: "Invalid price." });
        }
        const draft = editVariationPrice(session.tenantId, groupKey, itemId, nextPrice === null ? null : Math.round(nextPrice * 100) / 100);
        if (!draft) return res.status(404).json({ ok: false, error: "Group draft not found." });
        return res.status(200).json({ ok: true, draft, message: `Updated private variation price in “${draft.title}”. Nothing was posted.` });
      }
      if (operation === "editLocation") {
        const loc = action.location == null || String(action.location).trim() === "" ? null : String(action.location).trim().slice(0, 80);
        const draft = editVariationLocation(session.tenantId, groupKey, itemId, loc);
        if (!draft) return res.status(404).json({ ok: false, error: "Group draft not found." });
        return res.status(200).json({ ok: true, draft, message: `Updated variation location in “${draft.title}”.` });
      }
      return res.status(400).json({ ok: false, error: "Unknown group draft operation." });
    }
    return res.status(400).json({ ok: false, error: "Unknown variation draft edit target." });
  }
  if (action?.type === "approve_draft") {
    const target = String(action.target || "");
    if (target === "group_draft") {
      const groupId = String(action.groupId || "").trim();
      const existing = getGroupDraft(session.tenantId, groupId);
      if (!existing) return res.status(404).json({ ok: false, error: "Group draft not found." });
      if (
        findBlockedListing({ title: existing.title, sku: existing.id }) ||
        existing.variations.some((v) => findBlockedListing({ title: v.name, sku: v.itemId, metadata: v.attributes }))
      ) {
        return res.status(403).json({ ok: false, error: "This item can't be listed or posted from Boss Listers." });
      }
      const activeVariations = existing.variations.filter((v) => !v.splitToSolo);
      if (activeVariations.length < 2) {
        return res.status(400).json({ ok: false, error: "A variation group draft needs at least 2 active variations before approval." });
      }
      const current = getGroupDraft(session.tenantId, groupId);
      if (!current) return res.status(404).json({ ok: false, error: "Group draft not found." });
      if (!isHandGrouped(current)) return res.status(409).json({ ok: false, error: "Only items Joshua hand-groups can be approved as a variation listing." });
      const draft = approveGroupDraft(session.tenantId, groupId);
      if (!draft) return res.status(404).json({ ok: false, error: "Group draft not found." });
      return res.status(200).json({
        ok: true,
        draft,
        message: `Approved variation group draft “${draft.title}” as Ready. Nothing was posted.`,
      });
    }
    if (target === "stock") {
      const owner = await requireOwnerSession(req, res);
      if (!owner) return;
      const sku = String(action.sku || "").trim();
      const operation = String(action.operation || "approve").trim();
      if (!SKU_RULE.test(sku) || !["approve", "unapprove", "archive", "restore"].includes(operation)) {
        return res.status(400).json({ ok: false, error: "Invalid stock approval action." });
      }
      try {
        const current = await getStockItem(owner.tenantId, sku);
        if (!current) return res.status(404).json({ ok: false, error: "Item not found." });
        if (operation === "approve" && findBlockedListing(current)) {
          return res.status(403).json({ ok: false, error: "This item can't be listed or posted from Boss Listers." });
        }
        const out = await stockAct(owner, { action: operation, sku });
        if (out.error) return res.status(out.status || 400).json({ ok: false, error: out.error });
        const verbs: Record<string, string> = {
          approve: "Approved",
          unapprove: "Sent back for review",
          archive: "Archived",
          restore: "Restored",
        };
        return res.status(200).json({
          ok: true,
          item: out.item,
          message: `${verbs[operation]} stock draft “${out.item?.title || sku}”. Nothing was posted.`,
        });
      } catch (err: any) {
        return res.status(500).json({ ok: false, error: err?.message || "Could not update stock draft status." });
      }
    }
    return res.status(400).json({ ok: false, error: "Unknown draft approval target." });
  }
  if (action?.type === "send_video_to_shelfline") {
    const draftId = String(action.draftId || "").trim();
    const channelId = String(action.channelId || "").trim();
    if (!draftId || !channelId) {
      return res.status(400).json({ ok: false, error: "draftId and channelId are required." });
    }
    try {
      const draft = await getVideoDraft(draftId);
      if (!draft) return res.status(404).json({ ok: false, error: "Video draft not found." });
      if (draft.tenantId !== session.tenantId) return res.status(403).json({ ok: false, error: "Not your draft." });
      if (
        (draft.items || []).some((it: any) => findBlockedListing(it)) ||
        findBlockedListing({ title: draft.title })
      ) {
        return res.status(403).json({ ok: false, error: "This item can't be listed or posted from Boss Listers." });
      }
      if (!["ready_for_review", "approved"].includes(String(draft.status || ""))) {
        return res.status(409).json({ ok: false, error: "Approve this video draft first before sending to Shelfline." });
      }
      const env = { ...process.env };
      await loadShelflineSettings(env);
      const sent = await postShelflineDraft(
        {
          id: draft.id,
          channelId,
          channel: draft.channel,
          title: draft.title,
          description: draft.description,
          tags: draft.tags,
          thumbnailFrame: draft.thumbnailFrame,
          videoFilePath: draft.videoFilePath,
          items: draft.items,
          scripts: [],
        },
        fetch,
        env,
      );
      if (sent.offline) {
        return res.status(200).json({
          ok: false,
          offline: true,
          reason: sent.reason,
          message: `Shelfline is unreachable (${sent.reason}). Draft is saved locally.`,
        });
      }
      if (!sent.ok) {
        return res.status(400).json({ ok: false, error: sent.error || "Shelfline rejected the draft." });
      }
      const updated = await updateVideoDraftStatus(draft.id, {
        shelflineDraftId: sent.draftId || null,
        shelflineStatus: sent.status || "sent",
        shelflineError: null,
      });
      return res.status(200).json({
        ok: true,
        draftId: sent.draftId,
        draft: updated,
        message: `Sent video draft “${draft.title}” to Shelfline (${action.channelName || channelId}) for review.`,
      });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Could not send video draft to Shelfline." });
    }
  }
  if (action?.type === "ebay_listing_video_send") {
    const owner = await requireOwnerSession(req, res);
    if (!owner) return;
    const draftId = action.draftId ? String(action.draftId).trim() : "";
    const listing = action.listing && typeof action.listing === "object" ? action.listing : {};
    const videoPath = String(action.videoPath || (draftId ? `draft:${draftId}` : "")).trim();
    const expectedSha = String(action.videoSha256 || "").trim();
    if (!videoPath || !expectedSha) {
      return res.status(400).json({ ok: false, error: "Preview the listing video first before sending to eBay." });
    }
    if (findBlockedListing(listing)) {
      return res.status(403).json({ ok: false, error: "This item can't be listed or posted from Boss Listers." });
    }
    try {
      const preview = draftId
        ? await previewVideoDraftForEbay({
            draftId,
            tenantId: owner.tenantId,
            listingOverride: Object.keys(listing).length ? listing : null,
            isOwner: true,
          })
        : await previewListingVideo({
            listing,
            videoPath,
            tenantId: owner.tenantId,
            isOwner: true,
          });
      const binding = preview?.approvalBinding || preview?.approval || null;
      if (!preview?.ok || !binding?.approvalToken) {
        const status = preview?.code === "blocked_item" || preview?.code === "forbidden_draft" ? 403 : 400;
        return res.status(status).json({
          ok: false,
          code: preview?.code,
          error: preview?.error || "Video preview check failed.",
        });
      }
      if (preview.video?.sha256 !== expectedSha) {
        return res.status(409).json({
          ok: false,
          code: "video_changed",
          error: "The video file changed after you previewed it. Preview it again before sending to eBay.",
        });
      }
      const store = createVideoJobStore();
      const approval = {
        ...binding,
        approved: true,
        confirm: SEND_VIDEO_CONFIRM,
        approvedBy: owner.userId || "owner",
        approvedTenantId: owner.tenantId,
        approvedAt: new Date().toISOString(),
      };
      const result = draftId
        ? await sendVideoDraftToEbay({
            draftId,
            tenantId: owner.tenantId,
            listingOverride: Object.keys(listing).length ? listing : null,
            approval,
            isOwner: true,
            store,
            maxPollAttempts: 2,
            pollDelayMs: 2000,
          })
        : await sendVideoToEbayListing({
            tenantId: owner.tenantId,
            listing,
            videoPath,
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
      const message = result.ok
        ? result.status === "live"
          ? `Attached video to live eBay listing (${result.videoId || listing.listingId || listing.sku}).`
          : `Uploaded video to eBay (${result.videoId || "processing"}). Poll status if eBay is still processing it.`
        : result.error || "Could not send video to eBay.";
      return res.status(status).json({ ...result, message });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Could not attach video to eBay listing." });
    }
  }
  if (action?.type === "pinterest_create_board") {
    const owner = await requireOwnerSession(req, res);
    if (!owner) return;
    const name = typeof action.name === "string" ? action.name.trim() : "";
    if (!name || name.length > 50) {
      return res.status(400).json({ ok: false, error: "Board name must be 1–50 characters." });
    }
    const description = typeof action.description === "string" ? action.description.trim().slice(0, 500) : "";
    try {
      const data = await pinterestTenant.createPinterestBoard(owner.tenantId, { name, description });
      if (!data.ok) return res.status(data.reasonCode === "not_connected" ? 409 : data.reasonCode === "missing_board_write" ? 403 : 502).json(data);
      return res.status(200).json({ ...data, message: `Created Pinterest board "${data.board.name}".` });
    } catch (err: any) {
      const failure = pinterestTenant.pinterestFailure(err, "Could not create Pinterest board. Try again shortly.");
      return res.status(failure.statusCode).json({ ok: false, error: failure.detail, reasonCode: failure.reasonCode, ...(failure.fixUrl ? { fixUrl: failure.fixUrl } : {}) });
    }
  }
  if (action?.type === "stock_photo_use") {
    // Stock Photo Finder: Josh confirmed using one free candidate as photo 1.
    // Everything is re-checked here against the real item (blocked, New-only,
    // not listed) and the candidate is re-found by a fresh server-side search
    // — no URL from chat is trusted. His own photos stay after photo 1.
    const owner = await requireOwnerSession(req, res);
    if (!owner) return;
    const sku = String(action.sku || "").trim();
    const index = Number(action.index);
    if (!sku || !Number.isInteger(index) || index < 0) {
      return res.status(400).json({ ok: false, error: "Choose a stock photo candidate first." });
    }
    try {
      const { searchStockPhotos, applyStockPhoto } = require("../../../lib/stockPhotoFinder");
      const item = await getStockItem(owner.tenantId, sku);
      if (!item) return res.status(404).json({ ok: false, error: "Item not found" });
      const found = await searchStockPhotos(item);
      if (found.blocked) return res.status(403).json({ ok: false, error: found.error });
      if (found.eligible === false) return res.status(400).json({ ok: false, error: found.warning });
      if (!found.ok) return res.status(502).json({ ok: false, error: found.error || "The free photo sources could not be reached just now." });
      const candidate = (found.candidates || [])[index];
      if (!candidate) return res.status(400).json({ ok: false, error: "That photo candidate is no longer available. Search again on the Stock page." });
      const out = await applyStockPhoto({ tenantId: owner.tenantId, sku, candidate });
      if (!out.ok) return res.status(out.status || 400).json({ ok: false, error: out.error });
      return res.status(200).json({
        ok: true,
        message: `Stock photo is now photo 1 for ${sku}. Your own photos are still there after it.`,
        provenanceStored: out.provenanceStored,
        ...(out.note ? { note: out.note } : {}),
      });
    } catch {
      return res.status(500).json({ ok: false, error: "That stock photo could not be saved right now. Try again in a minute." });
    }
  }
  if (action?.type === "disconnect_account") {
    const owner = await requireOwnerSession(req, res);
    if (!owner) return;
    const kind = String(action.kind || "").trim().toLowerCase();
    const platform = String(action.platform || "").trim().toLowerCase();
    const label = String(action.label || platform || "account").trim();
    if (!platform || !["marketplace", "pinterest", "social"].includes(kind)) {
      return res.status(400).json({ ok: false, error: "Specify a valid account to disconnect." });
    }
    try {
      if (kind === "pinterest") {
        await pinterestTenant.deletePinterestCredentials(owner.tenantId);
        return res.status(200).json({ ok: true, disconnected: true, message: "Disconnected Pinterest." });
      }
      if (kind === "social") {
        if (!DISCONNECTABLE_SOCIALS.has(platform)) {
          return res.status(400).json({ ok: false, error: `Unknown social platform: ${platform}` });
        }
        const env = {
          SUPABASE_URL: process.env.SUPABASE_URL,
          SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY,
          SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
          SECRET_KEY: process.env.SECRET_KEY,
        };
        await supabaseCredentials.deleteSocialMediaCredentials(env, owner.userId, platform);
        return res.status(200).json({ ok: true, platform, disconnected: true, message: `Disconnected ${label}.` });
      }
      if (!DISCONNECTABLE_MARKETPLACES.has(platform)) {
        return res.status(400).json({ ok: false, error: `Unknown marketplace: ${platform}` });
      }
      const authHeader = req.headers.authorization || "";
      const userAccessToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
      if (!userAccessToken) {
        return res.status(401).json({ ok: false, error: "Missing session" });
      }
      const rpcRes = await fetch(`${process.env.SUPABASE_URL}/rest/v1/rpc/disconnect_marketplace_connection`, {
        method: "POST",
        headers: {
          apikey: process.env.SUPABASE_ANON_KEY || "",
          Authorization: `Bearer ${userAccessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(
          platform === "whatnot"
            ? { p_marketplace: "whatnot", p_environment: "production" }
            : { p_marketplace: platform },
        ),
        signal: AbortSignal.timeout(10_000),
      });
      if (!rpcRes.ok) {
        return res.status(502).json({ ok: false, error: `Disconnect failed (HTTP ${rpcRes.status}).` });
      }
      const disconnected = Boolean(await rpcRes.json());
      return res.status(200).json({ ok: true, platform, disconnected, message: `Disconnected ${label}.` });
    } catch (err: any) {
      return res.status(502).json({ ok: false, error: err?.message || `Could not disconnect ${label}.` });
    }
  }
  if (action?.type === "order_update") {
    const orderId = String(action.orderId || "").trim();
    if (!orderId) return res.status(400).json({ ok: false, error: "Choose an order to update." });
    const checked = validateOrderUpdate(action.changes || {});
    if (!checked.ok) return res.status(400).json({ ok: false, error: checked.error });
    try {
      const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
      const { data: order, error: fetchError } = await supabase
        .from("orders")
        .select("*")
        .eq("id", orderId)
        .eq("tenant_id", session.tenantId)
        .single();
      if (fetchError || !order) {
        return res.status(404).json({ ok: false, error: "Order not found." });
      }
      const updateData: Record<string, any> = {
        ...checked.changes,
        updated_at: new Date().toISOString(),
      };
      if (checked.changes.order_status === "shipped" && !order.shipped_at) {
        updateData.shipped_at = new Date().toISOString();
      }
      const { data: updatedOrder, error: updateError } = await supabase
        .from("orders")
        .update(updateData)
        .eq("id", orderId)
        .eq("tenant_id", session.tenantId)
        .select("*, order_items(*)")
        .single();
      if (updateError) throw updateError;
      return res.status(200).json({
        ok: true,
        order: updatedOrder,
        message: `Updated order ${updatedOrder.marketplace_order_id || orderId}.`,
      });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || "Order update failed." });
    }
  }
  if (action?.type === "outbound_stock_sync") {
    const site = String(action.site || "").trim().toLowerCase();
    const targetSku = String(action.sku || "").trim();
    if (!OUTBOUND_SYNC_SITES.has(site) || !SKU_RULE.test(targetSku)) {
      return res.status(400).json({ ok: false, error: "Specify a valid site (facebook, instagram, shopify) and SKU." });
    }
    const actor = site === "shopify" ? session : await requireOwnerSession(req, res);
    if (!actor) return;
    try {
      const product = await getStockItem(actor.tenantId, targetSku);
      if (!product) return res.status(404).json({ ok: false, error: `Product not found: ${targetSku}` });
      try {
        assertListable(product);
      } catch (guardErr: any) {
        return res.status(guardErr.statusCode || 403).json({ ok: false, error: guardErr.message });
      }
      if (site === "facebook") {
        const listing = await syncToFacebook(product, { dryRun: false, confirm: LIVE_CONFIRM }, actor.tenantId);
        return res.status(200).json({ ok: true, site, listing, message: `Listing created on Facebook Marketplace for ${targetSku}.` });
      }
      if (site === "instagram") {
        const listing = await syncToInstagram(product, { dryRun: false, confirm: LIVE_CONFIRM }, actor.tenantId);
        return res.status(200).json({ ok: true, site, listing, message: `Listing created on Instagram Shop for ${targetSku}.` });
      }
      const gate = await gateTrialAction(actor, res, "publish");
      if (!gate) return;
      const listing = await new ShopifyConnector().createListing(
        { ...product, tenantId: actor.tenantId },
        { dryRun: false, confirm: LIVE_CONFIRM },
      );
      const trial = await recordTrialAction(actor, "publish", targetSku);
      return res.status(200).json({
        ok: true,
        site,
        listing,
        listingId: listing?.listingId || null,
        listingUrl: listing?.url || null,
        trial,
        message: `Product created on Shopify for ${targetSku}.`,
      });
    } catch (err: any) {
      return res.status(err?.statusCode || 502).json({ ok: false, error: err?.message || `Outbound sync to ${site} failed.` });
    }
  }
  const sku = String(action?.sku || "");
  if (!action || !SKU_RULE.test(sku))
    return res.status(400).json({ ok: false, error: "Nothing to confirm." });

  try {
    const item = await getStockItem(session.tenantId, sku);
    if (!item) return res.status(404).json({ ok: false, error: "Item not found." });

    if (action.type === "open_listing_photo") {
      const photoCount = Array.isArray(item.image_urls)
        ? item.image_urls.filter(Boolean).length
        : item.image_url
          ? 1
          : 0;
      const listingId = String(item.ebay_listing_id || "");
      if (item.status !== "active" || photoCount !== 0 || !/^\d{6,20}$/.test(listingId)) {
        return res
          .status(409)
          .json({
            ok: false,
            error: "This is no longer a photo-less live eBay listing with a safe listing ID.",
          });
      }
      return res.status(200).json({
        ok: true,
        navigate: `https://www.ebay.com/itm/${listingId}`,
        message:
          "Opening the live eBay item. Choose Revise listing, then Photos. Buddy did not change the listing.",
      });
    }

    if (action.type === "set_price") {
      if ((item.parent_sku || item.listing_config?.variationGroup) && item.ebay_listing_id) return res.status(409).json({ ok: false, error: "This option is live on eBay. Use the confirmed option edit to change its price." });
      if (findBlockedListing(item)) {
        return res.status(403).json({ ok: false, error: "This item can't be listed or posted from Boss Listers." });
      }
      if (action.from != null && Number(action.from) !== Number(item.price)) {
        await recordOutcome({ tenantId: session.tenantId, task: `Price change for SKU ${sku}`, result: "The saved price had changed, so the stale proposal was refused.", status: "failed", source: "price-change", metadata: { sku } }).catch(() => {});
        await recordFailureRule({ tenantId: session.tenantId, task: `price change for SKU ${sku}`, result: "The saved price had changed; refresh the proposal before confirming." }).catch(() => {});
        return res.status(409).json({ ok: false, error: "The saved price changed. Review it again." });
      }
      const edit = editableFields(item, { price: action.to });
      if (!edit.ok) {
        await recordOutcome({ tenantId: session.tenantId, task: `Price change for SKU ${sku}`, result: edit.error, status: "failed", source: "price-change", metadata: { sku } }).catch(() => {});
        await recordFailureRule({ tenantId: session.tenantId, task: `price change for SKU ${sku}`, result: edit.error }).catch(() => {});
        return res.status(400).json({ ok: false, error: edit.error });
      }
      const updated = await updateStockItem(session.tenantId, sku, edit.changes, item.updated_at);
      if (!updated) {
        await recordOutcome({ tenantId: session.tenantId, task: `Price change for SKU ${sku}`, result: "The item changed before the confirmed update could be saved.", status: "failed", source: "price-change", metadata: { sku } }).catch(() => {});
        await recordFailureRule({ tenantId: session.tenantId, task: `price change for SKU ${sku}`, result: "The inventory item changed while confirming; reread current price and propose again." }).catch(() => {});
        return res
          .status(409)
          .json({ ok: false, error: "That item changed while you were deciding. Ask me again." });
      }
      await recordOutcome({ tenantId: session.tenantId, task: `Price changed for SKU ${sku}`, result: `Saved inventory price ${Number(item.price).toFixed(2)} to ${Number(updated.price).toFixed(2)} after Josh confirmed.`, source: "price-change", metadata: { sku, from: item.price, to: updated.price } }).catch(() => {});
      return res
        .status(200)
        .json({
          ok: true,
          message:
            action.source === "sold_comp_repair"
              ? `Saved inventory price is now $${Number(updated.price).toFixed(2)}. This did not revise the live marketplace listing.`
              : `Price is now $${Number(updated.price).toFixed(2)}.`,
        });
    }

    if (action.type === "post_listing") {
      const platforms = normalizePlatforms(action.platforms);
      if (!platforms.length) return res.status(400).json({ ok: false, error: "Pick at least one site." });
      const { status, json } = await postSavedProduct({
        tenantId: session.tenantId,
        body: { productSKU: sku, platforms, confirmLive: LIVE_CONFIRM },
        poster,
        loadProduct: async () => item,
      });
      const results = json.results || {};
      const lines = Object.entries(results).map(
        ([p, r]: [string, any]) => `${p}: ${r?.success ? "live" : r?.error || "did not post"}`,
      );
      return res.status(status).json({ ...json, message: lines.join("; ") || json.error });
    }
    if (action?.type === "omni_save_product") {
      // Shared with /api/omni-lister/save — unpublished inventory row, and the
      // previous row comes back with this reply when one was replaced.
      const rawProduct = action.product && typeof action.product === "object" ? action.product : {};
      const product: any = { ...rawProduct };
      const title = String(product.title || "").trim().slice(0, 300);
      if (!title) return res.status(400).json({ ok: false, error: "A product title is required." });
      product.title = title;
      if (product.price != null) {
        const price = Number(product.price);
        if (!Number.isFinite(price) || price < 0) return res.status(400).json({ ok: false, error: "Price must be a number of 0 or more." });
        product.price = Math.round(price * 100) / 100;
      } else {
        product.price = 0;
      }
      try {
        assertListable(product);
      } catch (err: any) {
        return res.status(err.statusCode || 403).json({ ok: false, error: err.message });
      }
      try {
        await assertTrialAvailable(session, "draft");
      } catch (err: any) {
        if (err?.statusCode === 402) return res.status(402).json({ ok: false, error: err.message, trial: err.trial, plans: PLAN_CHOICES });
        throw err;
      }
      const { saveOmniListerProduct } = require("../../../lib/omniSave");
      const out: any = await saveOmniListerProduct({ session, product, body: {} });
      if (!out.ok) return res.status(out.status || 500).json(out.json);
      const sku = out.json?.sku || product.sku;
      try {
        await recordTrialAction(session, "draft", sku);
      } catch {
        // never fail the save because the meter could not be written
      }
      const prev = out.json?.previous;
      const message = prev
        ? `Saved "${title}" to inventory (sku ${sku}). Replaced the previous row — was: "${prev.title}" at $${Number(prev.price || 0).toFixed(2)}, status ${prev.status || "unknown"}${prev.published ? ", published" : ", unpublished"}. Those values are in this reply if you want them back.`
        : `Saved "${title}" to inventory (sku ${sku}) as an unpublished draft.`;
      return res.status(200).json({ ok: true, message, product: out.json?.product || null, previous: prev || null, sku });
    }
    if (action?.type === "post_everything_live") {
      // Same budget the page enforces per tenant (max 10 / window).
      const { checkTenantRateLimit } = require("../../../lib/rateLimit");
      if (!checkTenantRateLimit(session.tenantId, "post-everything", { max: 10 }).allowed) {
        return res.status(429).json({ ok: false, success: false, error: "Customer usage limit reached. Please try again later." });
      }
      const title = String(action.product?.title || "").trim().slice(0, 200);
      if (!title) return res.status(400).json({ ok: false, success: false, error: "A product title is required." });
      const price = Number(action.product?.price);
      const productInfo: any = {
        title,
        description: String(action.product?.description || "").slice(0, 5000),
        price: Number.isFinite(price) && price >= 0 ? price : 0,
        condition: action.product?.condition ? String(action.product.condition).slice(0, 60) : null,
      };
      if (action.product?.id && /^[A-Za-z0-9._-]{3,60}$/.test(String(action.product.id))) productInfo.id = String(action.product.id);
      const { PLATFORM_FOR } = require("../../../lib/postEverythingPlan");
      const allowed = new Set(Object.keys(PLATFORM_FOR));
      const seen = new Set<string>();
      for (const m of Array.isArray(action.marketplaces) ? action.marketplaces : []) {
        const id = String(m || "").trim().toLowerCase();
        if (allowed.has(id)) seen.add(id);
      }
      if (seen.size === 0) return res.status(400).json({ ok: false, success: false, error: "Pick at least one supported marketplace." });
      const photo =
        typeof action.photoDataUrl === "string" &&
        /^data:image\/(jpeg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(action.photoDataUrl) &&
        action.photoDataUrl.length <= 17 * 1024 * 1024
          ? action.photoDataUrl
          : undefined;
      try {
        assertListable({ ...productInfo, sku: productInfo.id });
      } catch (err: any) {
        return res.status(err.statusCode || 403).json({ ok: false, success: false, error: err.message });
      }
      const { runPostEverything } = require("../../../lib/postEverything");
      try {
        // Live posting is implied by the confirmed card — never by a request field.
        const out = await runPostEverything({ session, productInfo, marketplaces: [...seen], photo, live: true });
        return res.status(out.status).json(out.json);
      } catch (err: any) {
        if (err?.statusCode === 402 || err?.name === "TrialExhaustedError") {
          return res.status(402).json({ ok: false, success: false, error: err.message, trial: err.trial, plans: PLAN_CHOICES });
        }
        throw err;
      }
    }
    if (action?.type === "storefront_offer_action") {
      // Owner-only, like the page: this spends the shared platform eBay account.
      const owner = await requireOwnerSession(req, res);
      if (!owner) return;
      const offerAction = action.action === "publish" || action.action === "end" ? action.action : null;
      if (!offerAction) return res.status(400).json({ ok: false, error: 'Unknown action. Use "publish" or "end".' });
      const offerId = String(action.offerId || "").trim();
      if (!/^\d{6,20}$/.test(offerId)) return res.status(400).json({ ok: false, error: "Bad offer id." });
      const { actOnEbayOffer, PHRASES } = require("../../../lib/storefrontAction");
      // The confirmed card is the proof of approval — the phrase is supplied
      // server-side, never from chat.
      const out = await actOnEbayOffer({ action: offerAction, offerId, confirm: PHRASES[offerAction] });
      return res.status(out.status).json(out.json);
    }
    if (action?.type === "manual_status_mark") {
      const sku = String(action.sku || "").trim();
      const marketplace = String(action.marketplace || "").trim().toLowerCase();
      const status = String(action.status || "").trim().toLowerCase();
      const allowedStatuses = ["draft", "ready_to_post", "posted", "sold", "ended"];
      const { MANUAL_PLATFORMS } = require("../../../lib/channels/manualPackage");
      if (!/^[A-Za-z0-9._-]{1,60}$/.test(sku)) return res.status(400).json({ ok: false, error: "Bad sku." });
      if (!MANUAL_PLATFORMS[marketplace]) return res.status(400).json({ ok: false, error: "Not a manual channel." });
      if (!allowedStatuses.includes(status)) return res.status(400).json({ ok: false, error: `status must be one of: ${allowedStatuses.join(", ")}.` });
      const listingUrl = typeof action.listingUrl === "string" && /^https?:\/\//i.test(action.listingUrl) ? action.listingUrl.slice(0, 500) : undefined;
      const listingId = action.listingId != null ? String(action.listingId).slice(0, 120) : undefined;
      const notes = action.notes != null ? String(action.notes).slice(0, 1000) : undefined;
      // Keep the previous value for the reply (Undo = one card back).
      let previous: any = null;
      try {
        const { createClient } = require("@supabase/supabase-js");
        const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
        const { data: prod } = await supabase.from("products").select("id").eq("tenant_id", session.tenantId).eq("sku", sku).maybeSingle();
        if (prod?.id) {
          const { data: prev } = await supabase.from("marketplace_listings").select("status,listing_id,listing_url,notes").eq("product_id", prod.id).eq("marketplace", marketplace).maybeSingle();
          previous = prev || null;
        }
      } catch {
        previous = null;
      }
      try {
        const { upsertManualListing } = require("../../../lib/supabaseInventory");
        const rows = await upsertManualListing({ tenantId: session.tenantId, sku, marketplace, status, listingUrl, listingId, notes });
        const message = previous
          ? `Marked ${sku} as "${status}" on ${MANUAL_PLATFORMS[marketplace].label}. Was: "${previous.status}"${previous.listing_url ? ` (${previous.listing_url.slice(0, 80)})` : ""}. Put it back with one more card if that was wrong.`
          : `Marked ${sku} as "${status}" on ${MANUAL_PLATFORMS[marketplace].label}. No previous tracking row.`;
        return res.status(200).json({ ok: true, message, listing: rows && rows[0], previous });
      } catch (err: any) {
        const statusCode = err?.statusCode && err.statusCode < 500 ? err.statusCode : 500;
        return res.status(statusCode).json({ ok: false, error: statusCode < 500 ? err.message : "Marking the listing failed. Nothing was changed." });
      }
    }
    if (action?.type === "intake_run") {
      const { checkTenantRateLimit } = require("../../../lib/rateLimit");
      if (!checkTenantRateLimit(session.tenantId, "intake-run", { max: 30 }).allowed) {
        return res.status(429).json({ ok: false, error: "Customer usage limit reached. Please try again later." });
      }
      const { listItems } = require("../../../lib/intake/store");
      const { runQueue, scheduleWorker, drainAllQueues } = require("../../../lib/intake/pipeline");
      const { depsForIntake } = require("../../../lib/intake/server");
      const queuedIds = () => listItems(session.tenantId).filter((i: any) => i.status === "queued").map((i: any) => i.id);
      const before = queuedIds();
      await runQueue(session.tenantId, before, await depsForIntake());
      scheduleWorker();
      void drainAllQueues();
      const after = queuedIds().length;
      return res.status(200).json({ ok: true, message: `Intake pipeline ran — ${before.length} queued item(s) were advanced; ${after} remain queued. Drafts only — nothing went live.`, queuedBefore: before.length, queuedAfter: after });
    }
    if (action?.type === "inventory_save") {
      // Shared with POST /api/inventory (POST branch): unpublished draft row.
      const raw = action.product && typeof action.product === "object" ? action.product : {};
      const sku = String(raw.sku || "").trim();
      const title = String(raw.title || "").trim().slice(0, 300);
      const price = Number(raw.price);
      if (!/^[A-Za-z0-9._-]{1,60}$/.test(sku)) return res.status(400).json({ ok: false, error: "Bad sku." });
      if (!title) return res.status(400).json({ ok: false, error: "A title is required." });
      if (!Number.isFinite(price) || price < 0) return res.status(400).json({ ok: false, error: "price must be a number of 0 or more." });
      const product: any = {
        sku,
        title,
        description: raw.description != null ? String(raw.description).slice(0, 5000) : undefined,
        price: Math.round(price * 100) / 100,
        quantity: raw.quantity != null ? Math.max(0, parseInt(String(raw.quantity), 10) || 0) : undefined,
        condition: raw.condition != null ? String(raw.condition).slice(0, 60) : undefined,
        category: raw.category != null ? String(raw.category).slice(0, 120) : undefined,
        imageUrl: raw.imageUrl != null ? String(raw.imageUrl).slice(0, 2000) : undefined,
        image_url: raw.imageUrl == null && raw.image_url != null ? String(raw.image_url).slice(0, 2000) : undefined,
        imageBase64: raw.imageBase64 != null ? String(raw.imageBase64) : undefined,
        imageMediaType: raw.imageMediaType != null ? String(raw.imageMediaType).slice(0, 40) : undefined,
        imageFilename: raw.imageFilename != null ? String(raw.imageFilename).slice(0, 80) : undefined,
        cardDetails: raw.cardDetails && typeof raw.cardDetails === "object" ? raw.cardDetails : undefined,
        card_details: raw.card_details && typeof raw.card_details === "object" ? raw.card_details : undefined,
      };
      if (product.imageBase64 && product.imageBase64.length > 14 * 1024 * 1024) {
        return res.status(400).json({ ok: false, error: "imageBase64 is too large (10 MB at most)." });
      }
      try {
        assertListable({ ...product, sku });
      } catch (err: any) {
        return res.status(err.statusCode || 403).json({ ok: false, error: err.message });
      }
      try {
        await assertTrialAvailable(session, "draft");
      } catch (err: any) {
        if (err?.statusCode === 402) return res.status(402).json({ ok: false, error: err.message, trial: err.trial, plans: PLAN_CHOICES });
        throw err;
      }
      // Previous row values for the reply (Undo = re-save one card back).
      let previous: any = null;
      try {
        const rows = await listInventory(session.tenantId);
        const hit = Array.isArray(rows) ? rows.find((r: any) => r && r.sku === sku) : null;
        if (hit) previous = { sku: hit.sku, title: hit.title, price: hit.price, quantity: hit.quantity, published: hit.published, status: hit.status, image_url: hit.image_url || null };
      } catch {
        previous = null;
      }
      try {
        const rows = await publishToInventory(product, session.tenantId, { published: false });
        try {
          await recordTrialAction(session, "draft", sku);
        } catch {
          // never fail the save because the meter could not be written
        }
        const message = previous
          ? `Saved "${title}" (sku ${sku}) as an unpublished draft. Replaced the existing row — was: "${previous.title}" at $${Number(previous.price || 0).toFixed(2)}${previous.published ? ", published" : ", unpublished"}. Those values are in this reply if you want them back.`
          : `Saved "${title}" (sku ${sku}) as an unpublished draft.`;
        return res.status(200).json({ ok: true, message, product: rows && rows[0], previous });
      } catch (err: any) {
        const statusCode = err?.statusCode && err.statusCode < 500 ? err.statusCode : 500;
        return res.status(statusCode).json({ ok: false, error: statusCode < 500 ? err.message : "Saving the listing failed. Nothing was changed." });
      }
    }
    if (action?.type === "listing_save") {
      // Shared semantics with the App Router POST/PUT /api/listings handlers.
      const { saveListing, updateListing, getListing } = require("../../../lib/store");
      const { generateForAll } = require("../../../lib/generator");
      const item = action.item && typeof action.item === "object" ? action.item : {};
      const input = item.input && typeof item.input === "object" ? item.input : null;
      if (!input) return res.status(400).json({ ok: false, error: "Listing input is required." });
      if (JSON.stringify(input).length > 200000) return res.status(400).json({ ok: false, error: "The input is too large (200 KB at most)." });
      try {
        assertListable(input);
      } catch (err: any) {
        return res.status(err.statusCode || 403).json({ ok: false, error: err.message });
      }
      let outputs = Array.isArray(item.outputs) && item.outputs.length ? item.outputs : null;
      if (!outputs && input) {
        try {
          outputs = generateForAll(input);
        } catch {
          outputs = null;
        }
      }
      if (!outputs || !outputs.length) return res.status(400).json({ ok: false, error: "Missing listing data — nothing to save." });
      if (outputs.length > 50) return res.status(400).json({ ok: false, error: "At most 50 outputs per listing." });
      const imageUrls = Array.isArray(item.imageUrls) ? item.imageUrls.filter((u: any) => typeof u === "string" && /^https?:\/\//i.test(u)).slice(0, 20) : [];
      const sessionId = item.sessionId != null ? String(item.sessionId).slice(0, 120) : "chat";
      const id = typeof item.id === "string" && /^[A-Za-z0-9._-]{1,120}$/.test(item.id) ? item.id : null;
      let previous: any = null;
      if (id) {
        try {
          previous = await getListing(id, session.tenantId);
        } catch {
          previous = null;
        }
      }
      try {
        const saved = id
          ? await updateListing(id, { tenantId: session.tenantId, sessionId, input, outputs, imageUrls }, session.tenantId)
          : await saveListing({ tenantId: session.tenantId, sessionId, input, outputs, imageUrls });
        if (!saved) return res.status(404).json({ ok: false, error: "Not found — the listing may have been deleted." });
        const message = previous
          ? `Saved listing ${saved.id}. It replaced the previous version — kept in this reply so it can be put back.`
          : `Saved listing ${saved.id}.`;
        return res.status(200).json({ ok: true, message, id: saved.id, previous });
      } catch (err: any) {
        return res.status(500).json({ ok: false, error: "Saving the listing failed. Nothing was changed." });
      }
    }
    if (action?.type === "listing_delete") {
      // Destructive, but confirm-guarded and the original is kept in the reply.
      const { getListing, deleteListing } = require("../../../lib/store");
      const id = String(action.id || "").trim();
      if (!/^[A-Za-z0-9._-]{1,120}$/.test(id)) return res.status(400).json({ ok: false, error: "Bad listing id." });
      let previous: any = null;
      try {
        previous = await getListing(id, session.tenantId);
      } catch {
        previous = null;
      }
      if (!previous) return res.status(404).json({ ok: false, error: "Not found — the listing may already be deleted." });
      try {
        const removed = await deleteListing(id, session.tenantId);
        if (!removed) return res.status(404).json({ ok: false, error: "Not found — the listing may already be deleted." });
        const title = previous?.payload?.input?.title;
        return res.status(200).json({
          ok: true,
          message: `Deleted listing ${id}${title ? ` ("${String(title).slice(0, 120)}")` : ""}. Its full contents are in this reply — ask me to save it back if you want it restored.`,
          previous,
        });
      } catch {
        return res.status(500).json({ ok: false, error: "Deleting the listing failed. Nothing was changed." });
      }
    }
    if (action?.type === "card_reel_render") {
      // Shared with POST /api/card-vault/[id]/reel — customer-scoped Remotion render.
      const cardId = String(action.cardId || "").trim();
      if (!/^card-[a-zA-Z0-9-]{8,80}$/.test(cardId)) return res.status(400).json({ ok: false, error: "Invalid card id." });
      const { enforceCustomerRateLimit } = require("../../../lib/customerRateLimit");
      if (!await enforceCustomerRateLimit(session, res, "card-showcase-reel", { max: 3, windowSeconds: 3600 })) return;
      const { renderCardReel } = require("../../../lib/cardReel");
      const out = await renderCardReel({ session, cardId });
      return res.status(out.status).json(out.json);
    }
    if (action?.type === "channel_video_save") {
      // Platform-wide creator channel config — owner only (like the page's
      // admin surface, but stricter: other tenants' sessions are refused here).
      const owner = await requireOwnerSession(req, res);
      if (!owner) return;
      const channel = action.channel && typeof action.channel === "object" ? action.channel : null;
      const id = String(channel?.id || "").trim();
      const name = String(channel?.name || "").trim();
      if (!/^[A-Za-z0-9._-]{1,80}$/.test(id)) return res.status(400).json({ ok: false, error: "Bad channel id." });
      if (!name || name.length > 200) return res.status(400).json({ ok: false, error: "Channel name is required (up to 200 characters)." });
      if (JSON.stringify(channel).length > 16000) return res.status(400).json({ ok: false, error: "Channel object is too large." });
      try {
        const { listChannels, saveChannel } = require("../../../lib/channelVideos");
        let previous: any = null;
        try { previous = (await listChannels()).find((c: any) => c && String(c.id) === id) || null; } catch { previous = null; }
        const saved = await saveChannel({ ...channel, id, name });
        const message = previous
          ? `Saved channel "${name}" (id ${id}). It was updated — the previous config is in this reply if you want it back.`
          : `Saved channel "${name}" (id ${id}).`;
        return res.status(200).json({ ok: true, message, channel: saved, previous });
      } catch {
        return res.status(500).json({ ok: false, error: "Saving the channel failed. Nothing was changed." });
      }
    }
    if (action?.type === "channel_category_mapping") {
      // Platform-wide category → channel mapping — owner only.
      const owner = await requireOwnerSession(req, res);
      if (!owner) return;
      const raw = action.categoryMapping && typeof action.categoryMapping === "object" && !Array.isArray(action.categoryMapping) ? action.categoryMapping : null;
      if (!raw) return res.status(400).json({ ok: false, error: "categoryMapping must be an object." });
      const entries = Object.entries(raw);
      if (!entries.length || entries.length > 200) return res.status(400).json({ ok: false, error: "The mapping needs 1-200 entries." });
      const mapping: Record<string, string> = {};
      for (const [k, v] of entries) {
        if (typeof k !== "string" || !k.trim() || k.length > 80) return res.status(400).json({ ok: false, error: "Every key must be a non-empty string of up to 80 characters." });
        mapping[k.trim()] = String(v).slice(0, 500);
      }
      try {
        const { getCategoryMapping, saveCategoryMapping } = require("../../../lib/channelVideos");
        let previous: any = null;
        try { previous = await getCategoryMapping(); } catch { previous = null; }
        const saved = await saveCategoryMapping(mapping);
        return res.status(200).json({ ok: true, message: `Saved the category → channel mapping (${entries.length} entr${entries.length === 1 ? "y" : "ies"}). The previous mapping is in this reply if you want it back.`, categoryMapping: saved, previous });
      } catch {
        return res.status(500).json({ ok: false, error: "Saving the mapping failed. Nothing was changed." });
      }
    }
    if (action?.type === "channel_connection_update") {
      // Link/unlink a channel's YouTube connection — owner only.
      const owner = await requireOwnerSession(req, res);
      if (!owner) return;
      const channelId = String(action.channelId || "").trim();
      if (!/^[A-Za-z0-9._-]{1,80}$/.test(channelId)) return res.status(400).json({ ok: false, error: "Bad channel id." });
      const youtubeChannelId = action.youtubeChannelId != null && String(action.youtubeChannelId).trim() !== "" ? String(action.youtubeChannelId).slice(0, 120) : null;
      const status = action.status != null && String(action.status).trim() !== "" ? String(action.status).slice(0, 40) : null;
      if (youtubeChannelId === null && status === null) return res.status(400).json({ ok: false, error: "Give me youtubeChannelId and/or status." });
      if (youtubeChannelId !== null && !/^[A-Za-z0-9_@.-]{1,120}$/.test(youtubeChannelId)) return res.status(400).json({ ok: false, error: "youtubeChannelId contains unsupported characters." });
      try {
        const { listChannels, updateChannelConnection } = require("../../../lib/channelVideos");
        let previous: any = null;
        try { previous = (await listChannels()).find((c: any) => c && String(c.id) === channelId) || null; } catch { previous = null; }
        if (!previous) return res.status(404).json({ ok: false, error: "Channel not found." });
        const updated = await updateChannelConnection(
          channelId,
          youtubeChannelId !== null ? youtubeChannelId : previous.youtubeChannelId ?? null,
          status !== null ? status : previous.status ?? null,
        );
        return res.status(200).json({ ok: true, message: `Updated channel ${channelId}’s YouTube connection. The previous values are in this reply.`, channel: updated, previous });
      } catch {
        return res.status(500).json({ ok: false, error: "Updating the connection failed. Nothing was changed." });
      }
    }
    if (action?.type === "channel_video_delete") {
      // Delete a platform-wide channel — owner only. Original kept in the reply.
      const owner = await requireOwnerSession(req, res);
      if (!owner) return;
      const channelId = String(action.channelId || "").trim();
      if (!/^[A-Za-z0-9._-]{1,80}$/.test(channelId)) return res.status(400).json({ ok: false, error: "Bad channel id." });
      try {
        const { listChannels, deleteChannel } = require("../../../lib/channelVideos");
        let previous: any = null;
        try { previous = (await listChannels()).find((c: any) => c && String(c.id) === channelId) || null; } catch { previous = null; }
        if (!previous) return res.status(404).json({ ok: false, error: "Channel not found — it may already be deleted." });
        await deleteChannel(channelId);
        return res.status(200).json({ ok: true, message: `Deleted channel "${previous.name || channelId}". Its full config is in this reply — ask me to save it back if you want it restored.`, previous });
      } catch {
        return res.status(500).json({ ok: false, error: "Deleting the channel failed. Nothing was changed." });
      }
    }
    if (action?.type === "commercial_job_create") {
      // Shared with POST /api/commercials — tenant-owned listing, spends the pipeline.
      const listingId = String(action.listingId || "").trim().slice(0, 120);
      if (!listingId) return res.status(400).json({ ok: false, error: "listingId is required." });
      const images = Array.isArray(action.images) ? action.images.filter((u: any) => typeof u === "string" && /^https:\/\//i.test(u)).slice(0, 20) : [];
      if (!images.length) return res.status(400).json({ ok: false, error: "Give me at least one https image URL." });
      const productName = action.productName != null ? String(action.productName).slice(0, 300) : undefined;
      const description = action.description != null ? String(action.description).slice(0, 5000) : undefined;
      try {
        assertListable({ title: productName, description });
      } catch (err: any) {
        return res.status(err.statusCode || 403).json({ ok: false, error: err.message });
      }
      const price = action.price != null && Number.isFinite(Number(action.price)) ? Number(action.price) : null;
      const { createCommercialJob } = require("../../../lib/commercialJob");
      const out = await createCommercialJob({ tenantId: session.tenantId, listingId, images, productName, description, price, sessionId: action.sessionId });
      return res.status(out.status).json(out.json);
    }
    if (action?.type === "lot_create") {
      // Private lot draft — re-checked against real inventory here; nothing is listed or posted.
      const lotsLib = require("../../../lib/lots");
      const title = String(action.title || "").trim();
      const price = Number(action.price);
      const memberSkus = lotsLib.cleanSkuList(action.memberSkus);
      const groupPhotoUrl = String(action.groupPhotoUrl || "").trim();
      const check = lotsLib.validateLot({ title, price, memberSkus, groupPhotoUrl });
      if (!check.ok) return res.status(400).json({ ok: false, error: check.errors.join("; ") });
      if (!/^https:\/\//i.test(groupPhotoUrl)) return res.status(400).json({ ok: false, error: "A lot needs an https group photo." });
      try {
        assertListable({ title });
      } catch (err: any) {
        return res.status(err.statusCode || 403).json({ ok: false, error: err.message });
      }
      const members: any[] = [];
      for (const sku of check.value.memberSkus) {
        const row = await getStockItem(session.tenantId, sku).catch(() => null);
        if (!row) return res.status(404).json({ ok: false, error: `${sku} is not in your inventory.` });
        if (Number(row.quantity) < 1) return res.status(409).json({ ok: false, error: `${sku} has 0 in stock.` });
        if (findBlockedListing(row)) {
          return res.status(403).json({ ok: false, error: "This item can't be listed or posted from Boss Listers." });
        }
        members.push(row);
      }
      const created = lotsLib.createLot(session.tenantId, check.value);
      if (!created.ok) return res.status(400).json({ ok: false, error: created.errors.join("; ") });
      const lotQuantity = Math.min(...members.map((m) => Number(m.quantity) || 0));
      return res.status(200).json({
        ok: true,
        lot: created.lot,
        lotQuantity,
        message: `Saved private lot draft "${created.lot.title}" (${created.lot.memberSkus.length} members, $${created.lot.price.toFixed(2)} for everything, ${lotQuantity} complete lot${lotQuantity === 1 ? "" : "s"}; photo order: group photo first, then member photos). Nothing is listed or synced — an eBay preview needs your separate OK.`,
      });
    }
    if (action?.type === "lot_edit") {
      // Private lot draft update — previous state snapshot goes back for one-card undo.
      const lotsLib = require("../../../lib/lots");
      const lotId = String(action.lotId || "").trim();
      const operation = String(action.operation || "").trim();
      const existing = lotsLib.getLot(session.tenantId, lotId);
      if (!existing) return res.status(404).json({ ok: false, error: "Lot not found." });
      if (operation === "undo") {
        const out = lotsLib.undoLot(session.tenantId, lotId);
        if (!out.ok) return res.status(400).json({ ok: false, error: out.error });
        return res.status(200).json({ ok: true, lot: out.lot, restored: out.restored, message: `Restored the previous state of lot "${out.lot.title}".` });
      }
      if (operation === "add_member") {
        const sku = String(action.memberSku || "").trim();
        if (!lotsLib.SKU_RE.test(sku)) return res.status(400).json({ ok: false, error: "memberSku is required." });
        if ((existing.memberSkus || []).includes(sku)) return res.status(409).json({ ok: false, error: `${sku} is already in this lot.` });
        const row = await getStockItem(session.tenantId, sku).catch(() => null);
        if (!row) return res.status(404).json({ ok: false, error: `${sku} is not in your inventory.` });
        if (Number(row.quantity) < 1) return res.status(409).json({ ok: false, error: `${sku} has 0 in stock.` });
        if (findBlockedListing(row)) {
          return res.status(403).json({ ok: false, error: "This item can't be listed or posted from Boss Listers." });
        }
        const out = lotsLib.updateLot(session.tenantId, lotId, { memberSkus: [...(existing.memberSkus || []), sku] });
        if (!out.ok) return res.status(400).json({ ok: false, error: (out.errors || [out.error]).join("; ") });
        return res.status(200).json({ ok: true, lot: out.lot, previous: out.previous, message: `Added ${sku} to lot "${out.lot.title}".` });
      }
      if (operation === "remove_member") {
        const sku = String(action.memberSku || "").trim();
        if (!lotsLib.SKU_RE.test(sku)) return res.status(400).json({ ok: false, error: "memberSku is required." });
        if (!(existing.memberSkus || []).includes(sku)) return res.status(404).json({ ok: false, error: `${sku} is not in this lot.` });
        if ((existing.memberSkus || []).length <= 2) return res.status(400).json({ ok: false, error: "A lot needs at least 2 members." });
        const out = lotsLib.updateLot(session.tenantId, lotId, { memberSkus: (existing.memberSkus || []).filter((s: string) => s !== sku) });
        if (!out.ok) return res.status(400).json({ ok: false, error: (out.errors || [out.error]).join("; ") });
        return res.status(200).json({ ok: true, lot: out.lot, previous: out.previous, message: `Removed ${sku} from lot "${out.lot.title}".` });
      }
      if (operation === "set_price") {
        const price = Number(action.price);
        if (!Number.isFinite(price) || price <= 0) return res.status(400).json({ ok: false, error: "A price greater than 0 is required." });
        const out = lotsLib.updateLot(session.tenantId, lotId, { price });
        if (!out.ok) return res.status(400).json({ ok: false, error: (out.errors || [out.error]).join("; ") });
        return res.status(200).json({ ok: true, lot: out.lot, previous: out.previous, message: `Lot "${out.lot.title}" is now $${out.lot.price.toFixed(2)} for everything.` });
      }
      if (operation === "set_group_photo") {
        const url = String(action.groupPhotoUrl || "").trim();
        if (!/^https:\/\//i.test(url)) return res.status(400).json({ ok: false, error: "The group photo must be an https URL." });
        const out = lotsLib.updateLot(session.tenantId, lotId, { groupPhotoUrl: url });
        if (!out.ok) return res.status(400).json({ ok: false, error: (out.errors || [out.error]).join("; ") });
        return res.status(200).json({ ok: true, lot: out.lot, previous: out.previous, message: `Lot "${out.lot.title}" now leads with the new group photo.` });
      }
      if (operation === "set_title") {
        const title = String(action.title || "").trim();
        if (!title) return res.status(400).json({ ok: false, error: "The title can't be empty." });
        if (title.length > lotsLib.MAX_TITLE) return res.status(400).json({ ok: false, error: `The title is ${title.length} chars; eBay's limit is ${lotsLib.MAX_TITLE}.` });
        try {
          assertListable({ title });
        } catch (err: any) {
          return res.status(err.statusCode || 403).json({ ok: false, error: err.message });
        }
        const out = lotsLib.updateLot(session.tenantId, lotId, { title });
        if (!out.ok) return res.status(400).json({ ok: false, error: (out.errors || [out.error]).join("; ") });
        return res.status(200).json({ ok: true, lot: out.lot, previous: out.previous, message: `Lot renamed to "${out.lot.title}".` });
      }
      return res.status(400).json({ ok: false, error: "Unknown lot operation." });
    }
    return res.status(400).json({ ok: false, error: "I don't know that action." });
  } catch (error: unknown) {
    return res.status(500).json({ ok: false, error: "That did not go through. Nothing was changed." });
  }
}
