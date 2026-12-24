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
import { getItem, updateItem } from "../../../lib/intake/store";
import { postDraftToEbay } from "../../../lib/intake/ebayPost";
import { runQueue } from "../../../lib/intake/pipeline";
import { depsForIntake } from "../../../lib/intake/server";
import { fetchSoldComps } from "../../../lib/compsIntelligence";
import { validMargin } from "../../../lib/buddy/repricing";

const { requireSession } = require("../../../lib/requireSession");
const { findBlockedListing } = require("../../../lib/listingGuards");
const { gateTrialAction, recordTrialAction } = require("../../../lib/trial/trialGate");
const { recordOutcome, recordFailureRule } = require("../../../lib/buddy/memory");
const {
  getStockItem,
  updateStockItem,
  listStock,
  publishToInventory,
} = require("../../../lib/supabaseInventory");
const { editableFields } = require("../../../lib/stockList");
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

const SKU_RULE = /^[A-Za-z0-9._-]{1,80}$/;
const poster = new MultiPlatformPoster();
export const config = { api: { bodyParser: { sizeLimit: "8mb" } }, maxDuration: 300 };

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
    return res.status(400).json({ ok: false, error: "I don't know that action." });
  } catch (error: unknown) {
    return res.status(500).json({ ok: false, error: "That did not go through. Nothing was changed." });
  }
}
