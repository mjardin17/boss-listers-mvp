import { buildCrossListDrafts } from "../../../lib/crossListEngine/adaptListing";
import type { NextApiRequest, NextApiResponse } from "next";
import { runTool } from "../../../lib/buddy/tools";
import { depsForTenant } from "../../../lib/buddy/server";
import { forwardLesson, loadLessons, saveLesson } from "../../../lib/buddy/lessons";
import { getConnectionHealth } from "../../../lib/connectionKeeper";
import { loadInboxContext } from "../../../lib/assistant/inboxContext";
import { composeDraft } from "../../../lib/assistant/draftComposer";
import { loadDrafts, loadVoiceProfile, makeId, saveDraft } from "../../../lib/assistant/store";
import { recipientForConversation } from "../../../lib/assistant/sources/recipients";
import { scanTrending, searchCheapestSources } from "../../../lib/sourcingService";
import { fetchSoldComps } from "../../../lib/compsIntelligence";
import {
  buyerKeyHash,
  orderHasOptOut,
  messageHasOptOut,
  buildRepeatBuyerProfiles,
  findMatchingStock,
  draftRepeatBuyerMessage,
  mondayWeekStart,
} from "../../../lib/repeatBuyerEngine";

const { createClient } = require("@supabase/supabase-js");
const { isRunTime, runMorningRun } = require("../../../lib/morningRun");
const { noWriteDb } = require("../../../lib/buddy/healthPass");
const { ebayTokenOrSkip } = require("../../../lib/buddy/ebayAccess");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const {
  findNewlyListedProducts,
  draftListedSocialContent,
  lastSuccessfulContentRunTimestamp,
} = require("../../../lib/listedSocialDrafts");
const execFileAsync = promisify(execFile);
export const config = { maxDuration: 300 };

function constantTimeEqual(a: string, b: string) {
  const crypto = require("node:crypto");
  const left = Buffer.from(a || "");
  const right = Buffer.from(b || "");
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

/** Everything one Morning Run needs, shared by the scheduled route and the health pass. */
type RunContext = {
  db: any;
  tenantId: string;
  runDate: string;
  timezone: string;
  dryRun?: boolean;
  deps?: any;
  recordLesson?: any;
};

/** The scheduled steps, once each. `dryRun` skips the write-y and send-y parts. */
export function buildMorningSteps({
  db,
  tenantId,
  runDate,
  timezone,
  dryRun = false,
  deps,
  recordLesson,
}: RunContext) {
  const inboxOptOutHashes = new Set<string>();
  let inboxForRepeat: any = null;
  const recordInboxOptOuts = (inbox: any) => {
    for (const conversation of inbox?.inbox?.conversations || []) {
      const incoming = (conversation.messages || []).filter(
        (message: any) => message.direction !== "out" && messageHasOptOut(message),
      );
      if (!incoming.length) continue;
      const identity = String(conversation.buyer || incoming[incoming.length - 1].from || "").trim();
      const hash = buyerKeyHash(
        {
          marketplace: conversation.store,
          ...(identity.includes("@") ? { buyer_email: identity } : { buyer_id: identity }),
        },
        `${process.env.REPEAT_BUYER_HASH_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || ""}:${tenantId}`,
      );
      if (hash) inboxOptOutHashes.add(hash);
    }
  };
  const { review, proposeGaps } = require("../../../lib/buddy/listingReview");
  let scanned: Awaited<ReturnType<typeof review>>;
  async function listingScan() {
    if (!scanned) scanned = await review(db, tenantId);
    return scanned;
  }
  const { recentOrders, weeklyStep } = require("../../../lib/buddy/weeklyProfit");
  const { syncEbayFinances } = require("../../../lib/ebayFinances");
  const { loadTrueProfit, groupByWeek, periodText } = require("../../../lib/trueProfit");
  let sales: any[],
    sources: any[] = [],
    skipSold = false;
  async function history() {
    return (sales ??= await recentOrders(db, tenantId));
  }
  // One eBay token for the watching steps; a missing or refused connection is
  // a plain skip, never a crash.
  const ebayApi = new (require("../../../lib/channels/apiConnectors").EbayConnector)();
  const token = () => ebayTokenOrSkip(() => ebayApi._getAccessToken(tenantId));
  const steps: Record<string, (ctx: any) => Promise<any>> = {
    inventory_sync: async () => {
      if (dryRun)
        return {
          status: "skipped",
          detail:
            "Dry run: stock counts left untouched (the real run does the confirmed safe-auto inventory sync).",
        };
      // The existing unattended script is the sole write path; it requires its explicit safety flag.
      try {
        await execFileAsync(
          process.execPath,
          ["scripts/inventory-count-sync.js", "--auto", "--confirm", "SYNC_ALL_SAFE"],
          { cwd: process.cwd(), timeout: 240000, maxBuffer: 2 * 1024 * 1024 },
        );
      } catch {
        // Do not copy raw connector output into a user-visible summary or lesson; it can contain sensitive upstream details.
        throw new Error("Existing inventory sync failed; check its run log for details.");
      }
      return { detail: "Existing inventory sync completed in its confirmed safe-auto mode." };
    },
    profit_leaks: async () => {
      const { detail, approvals } = await listingScan();
      // Pricing has one approval path. Keep leak warnings, not a competing break-even button.
      return { detail, approvals: approvals.map(({ action, ...warning }: any) => warning) };
    },
    relist_price_drop: async () => {
      const { pricing } = require("../../../lib/buddy/pricingReview");
      return pricing(tenantId, db, runDate).review(
        (await listingScan()).rows,
        await history(),
        sources,
        skipSold,
      );
    },
    cross_post: async () => {
      const scan = await listingScan();
      const orders = await history();
      return proposeGaps(
        scan,
        orders,
        runDate,
        buildCrossListDrafts,
        async (product: any, platform: string) => {
          const draft = await runTool(
            "propose_post",
            { sku: product.sku, platforms: [platform] },
            {
              ...deps,
              listProducts: async () => [product],
            },
          );
          return draft.action;
        },
      );
    },
    new_listing_content: async () => {
      const { data: previousRuns, error: previousError } = await db
        .from("morning_run_reports")
        .select("report,created_at")
        .eq("tenant_id", tenantId)
        .lt("run_date", runDate)
        .order("run_date", { ascending: false })
        .limit(30);
      if (previousError) throw new Error("The previous Morning Run timestamp could not be read.");
      const since =
        lastSuccessfulContentRunTimestamp(previousRuns || []) ||
        new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      const scanStartedAt = new Date().toISOString();
      const { data: listings, error: listingsError } = await db
        .from("marketplace_listings")
        .select("product_id,marketplace,status,listing_id,posted_at,created_at")
        .eq("tenant_id", tenantId)
        .in("status", ["active", "posted"])
        .or(`posted_at.gte.${since},created_at.gte.${since}`)
        .limit(5000);
      if (listingsError) throw new Error("New listing activity could not be checked.");
      const { data: products, error: productsError } = await db
        .from("products")
        .select("*")
        .eq("tenant_id", tenantId)
        .limit(5000);
      if (productsError) throw new Error("Product photo and price details could not be checked.");
      const now = Date.now();
      const plan = findNewlyListedProducts({
        listings: listings || [],
        products: products || [],
        since,
        now,
      });
      const campaign = `daily-${new Date(now).toISOString().slice(0, 10)}`;
      const approvals = plan.items.map(({ product, imageUrl, listedAt }: any) => {
        const content = draftListedSocialContent({ product, imageUrl }, { campaign });
        return {
          type: "new_listing_content",
          title: product.title || product.sku,
          summary: `Draft Pinterest, Facebook, and Instagram content for ${product.title || product.sku}. Nothing posts before your yes.`,
          productSku: product.sku,
          productTitle: product.title || product.sku,
          listedAt,
          photo: imageUrl,
          content,
          action: {
            type: "daily_social_post",
            sku: product.sku,
            title: product.title || product.sku,
            summary: `Post ${product.title || product.sku} to Pinterest, Facebook, and Instagram`,
            expected: {
              title: product.title,
              price: Number(product.price),
              imageUrl,
              slug: product.slug || "",
              shipping_cost: product.shipping_cost ?? null,
            },
          },
        };
      });
      const skipped =
        plan.skipped.noPhoto + plan.skipped.noPrice + plan.skipped.notCurrent + plan.skipped.missingProduct;
      return {
        detail: `${(listings || []).length} recent listing records checked; ${approvals.length} photo-ready content draft${approvals.length === 1 ? "" : "s"} prepared; ${skipped} skipped (missing photo/price, no longer active, or missing product).`,
        scanStartedAt,
        approvals,
      };
    },
    buyer_replies: async () => {
      const inbox = await loadInboxContext();
      inboxForRepeat = inbox;
      recordInboxOptOuts(inbox);
      const conversations = inbox?.inbox?.conversations || [];
      const voice = await loadVoiceProfile();
      const drafts = await loadDrafts();
      const waiting = conversations.filter((conversation: any) =>
        (conversation.messages || []).some((message: any) => message.direction !== "out"),
      );
      // Real listing details and order status for the replies: the tenant's
      // recent orders and the saved stock rows joined by listing id or SKU.
      const { matchOrder, orderFacts, stockFacts } = require("../../../lib/assistant/orderMatch");
      const { listStock } = require("../../../lib/supabaseInventory");
      const [orderRows, stock] = await Promise.all([
        deps.listOrders(new Date(Date.now() - 120 * 86400000).toISOString()).catch(() => []),
        listStock(tenantId).catch(() => []),
      ]);
      const dbOrders = (orderRows as any[]).map((o) => ({
        id: `${o.marketplace}:${o.marketplace_order_id}`,
        status: o.order_status || "unknown",
        buyer: String(o.buyer_name || o.buyer_id || ""),
        trackingNumber: o.tracking_number || null,
        needsShipping: /^paid$/i.test(o.order_status || "") && !o.tracking_number,
      }));
      const stockByListing = new Map((stock as any[]).map((p) => [String(p.ebay_listing_id || ""), p]));
      const stockBySku = new Map((stock as any[]).map((p) => [String(p.sku || ""), p]));
      let created = 0;
      let withFacts = 0;
      for (const conversation of waiting) {
        if (
          drafts.some(
            (draft: any) =>
              draft.conversationId === conversation.id && ["draft", "approved"].includes(draft.status),
          )
        )
          continue;
        const inbound = (conversation.messages || []).filter((message: any) => message.direction !== "out");
        const message = inbound[inbound.length - 1];
        if (!message) continue;
        const order = matchOrder(message, dbOrders as any);
        const stockItem =
          stockByListing.get(String(conversation.listingId || "")) ||
          stockBySku.get(String(conversation.itemSku || "")) ||
          null;
        const facts = [
          conversation.itemTitle ? `Item: ${conversation.itemTitle}` : "",
          conversation.listingId ? `eBay listing id: ${conversation.listingId}` : "",
          orderFacts(order),
          stockFacts(stockItem),
          `Store: ${conversation.store}`,
        ]
          .filter(Boolean)
          .join("\n");
        if (order || stockItem) withFacts += 1;
        let composed;
        try {
          composed = await composeDraft({ message, order, voice, extraFacts: facts });
        } catch (error: any) {
          return {
            status: created ? "done" : "skipped",
            detail: `${created} reply draft${created === 1 ? "" : "s"} prepared before drafting stopped. Needs an AI provider key (${String(error?.message || error).slice(0, 120)}) — reply drafting pauses until one is configured. Nothing was sent.`,
            ...(created
              ? {
                  approvals: [
                    {
                      type: "buyer_replies",
                      title: "Review buyer replies",
                      summary: `${created} new draft${created === 1 ? "" : "s"}; reply drafting then needs an AI provider key`,
                      href: "/buddy-live#messages",
                    },
                  ],
                }
              : {}),
          };
        }
        const recipient = recipientForConversation(conversation);
        const now = new Date().toISOString();
        await saveDraft({
          id: makeId("draft"),
          messageId: message.id,
          source: conversation.store,
          conversationId: conversation.id,
          buyer: conversation.buyer,
          recipientId: recipient.id || null,
          to: conversation.store === "email" ? message.from : conversation.buyer,
          subject: composed.reply.subject || conversation.subject,
          body: composed.reply.body,
          provider: composed.provider,
          model: composed.model,
          status: "draft",
          editedByUser: false,
          createdAt: now,
          updatedAt: now,
          approvedBody: null,
          approvedAt: null,
          sentAt: null,
          sendError: null,
        });
        created++;
      }
      return {
        detail: `${waiting.length} buyer conversation${waiting.length === 1 ? "" : "s"} checked; ${created} reply draft${created === 1 ? "" : "s"} prepared${created ? ` (${withFacts} with real order status and listing details)` : ""}. Nothing was sent.`,
        ...(waiting.length
          ? {
              approvals: [
                {
                  type: "buyer_replies",
                  title: "Review buyer replies",
                  summary: `${created} new draft${created === 1 ? "" : "s"}; ${waiting.length} buyer conversation${waiting.length === 1 ? "" : "s"} checked`,
                  href: "/buddy-live#messages",
                },
              ],
            }
          : {}),
      };
    },
    postorder_watch: async () => {
      const { review } = require("../../../lib/buddy/postOrderWatch");
      const t = await token();
      if (t.skip)
        return {
          status: "skipped",
          detail: `Returns, cases and feedback are not watched this run. ${t.skip}`,
        };
      return review(db, tenantId, runDate, { token: t.token, refreshToken: () => ebayApi._getAccessToken(tenantId, false, true), request: fetch });
    },
    shipping_saver: async () => {
      const { review } = require("../../../lib/buddy/shippingSaver");
      const t = await token();
      // Shippo rates do not need eBay; only the label-book comparison does.
      return review(db, tenantId, runDate, await history(), {
        token: t.skip ? undefined : t.token,
        request: fetch,
        shippoRequest: fetch,
      });
    },
    bundle_offers: async () => {
      const { review } = require("../../../lib/buddy/bundleOffers");
      const t = await token();
      if (t.skip) return { status: "skipped", detail: `Bundle offers are not drafted this run. ${t.skip}` };
      return review(db, tenantId, runDate, (await listingScan()).rows, { token: t.token, request: fetch });
    },
    offer_responder: async () => {
      const { runCheck } = require("../../../lib/buddy/offerResponder");
      const t = await token();
      if (t.skip) return { status: "skipped", detail: `Best Offers are not checked this run. ${t.skip}` };
      return runCheck(db, tenantId, { token: t.token, request: fetch, dryRun });
    },
    repeat_buyers: async () => {
      const baseBuyerHashSecret =
        process.env.REPEAT_BUYER_HASH_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || "";
      const buyerHashSecret = baseBuyerHashSecret ? `${baseBuyerHashSecret}:${tenantId}` : "";
      if (!buyerHashSecret)
        return {
          status: "skipped",
          detail:
            "Needs REPEAT_BUYER_HASH_SECRET set — repeat-buyer drafts pause until then. Nothing was drafted.",
        };
      if (!inboxForRepeat) inboxForRepeat = await loadInboxContext();
      recordInboxOptOuts(inboxForRepeat);
      const { data: orders, error: ordersError } = await db
        .from("orders")
        .select("*,order_items(*)")
        .eq("tenant_id", tenantId)
        .order("created_at", { ascending: false })
        .limit(10000);
      if (ordersError) throw new Error("Repeat-buyer order history could not be read.");
      const { data: products, error: productsError } = await db
        .from("products")
        .select("*")
        .eq("tenant_id", tenantId)
        .order("created_at", { ascending: false })
        .limit(5000);
      if (productsError) throw new Error("Repeat-buyer product details could not be read.");
      const stock = products || [];
      const profiles = (buildRepeatBuyerProfiles as any)({
        orders: orders || [],
        products: stock,
        secret: buyerHashSecret,
      });
      const optedOutKeys = new Set<string>();
      for (const order of orders || [])
        if (orderHasOptOut(order)) {
          const hash = buyerKeyHash(order, buyerHashSecret);
          if (hash) optedOutKeys.add(hash);
        }
      const weekStart = mondayWeekStart(new Date());
      const [{ data: preferences, error: preferenceError }, { data: drafted, error: draftedError }] =
        await Promise.all([
          db
            .from("repeat_buyer_preferences")
            .select("buyer_key_hash")
            .eq("tenant_id", tenantId)
            .eq("opted_out", true),
          db
            .from("repeat_buyer_outreach")
            .select("buyer_key_hash")
            .eq("tenant_id", tenantId)
            .eq("week_start", weekStart),
        ]);
      if (preferenceError || draftedError)
        throw new Error("Repeat-buyer consent or weekly contact safeguards could not be checked.");
      for (const preference of preferences || []) optedOutKeys.add(preference.buyer_key_hash);
      const weeklyDrafts = new Set((drafted || []).map((entry: any) => entry.buyer_key_hash));
      const matches = (findMatchingStock as any)(profiles, stock, {
        now: Date.now(),
        lookbackDays: 7,
        weeklyDrafts,
        optedOutKeys,
      });
      const approvals: any[] = [];
      for (const match of matches) {
        const message = draftRepeatBuyerMessage(match);
        const { error } = await db.from("repeat_buyer_outreach").insert({
          tenant_id: tenantId,
          buyer_key_hash: match.keyHash,
          marketplace: match.marketplace,
          week_start: weekStart,
          product_sku: match.product.sku,
          product_title: match.product.title || match.product.sku,
          draft_text: message,
          status: "drafted",
        });
        if (error?.code === "23505") continue;
        if (error) throw new Error("A repeat-buyer draft could not be safely queued.");
        approvals.push({
          type: "repeat_buyer_draft",
          step: "repeat_buyers",
          marketplace: match.marketplace,
          buyerKeyHash: match.keyHash,
          buyerLabel: match.buyerLabel,
          orderCount: match.orderCount,
          matchedOn: match.matchedOn,
          productSku: match.product.sku,
          productTitle: match.product.title || match.product.sku,
          message,
          sendMode: "copy_only",
        });
      }
      return {
        detail: `${profiles.length} repeat-buyer profiles checked; ${approvals.length} eligible new-stock message draft${approvals.length === 1 ? "" : "s"} queued. Explicit opt-outs and buyers already drafted this week were skipped. No messages were sent.`,
        approvals,
      };
    },
    sourcing_finder: async (ctx: any = {}) => {
      const skipSources = Array.isArray(ctx.skipSources) ? ctx.skipSources : [];
      const skipEbay = skipSources.some((source: string) => /^(ebay)$/i.test(source));
      skipSold = skipEbay;
      const fetchComps = skipEbay
        ? undefined
        : (query: string) =>
            fetchSoldComps({ query, source: "morning_run_sourcing", stage: "sourcing_finder" });
      const orders = await history();
      const { paidOrder } = require("../../../lib/ads/brain");
      const candidates = await (scanTrending as any)({ orders: orders.filter(paidOrder), limit: 8 });
      const researched = await Promise.all(
        candidates.slice(0, 3).map(async (candidate: any) => {
          let soldTitles: string[] = [];
          const lookup =
            fetchComps &&
            (async (query: string) => {
              const comps: any = await fetchComps(query);
              soldTitles = (comps?.items || []).map((item: any) => item.title).filter(Boolean);
              return comps;
            });
          const result = await (searchCheapestSources as any)(candidate.title, {
            fetchComps: lookup,
            skipSources,
            preferredSources: ctx.preferredSources || [],
          });
          return {
            title: candidate.title,
            soldTitles,
            soldComps: result.soldComps,
            offers: (result.offers || []).slice(0, 3).map((offer: any) => ({
              source: offer.source,
              title: offer.title,
              url: offer.url,
              price: offer.price,
              shippingCost: offer.shippingCost,
              estimatedProfit: offer.estimatedProfit,
            })),
          };
        }),
      );
      sources = researched;
      const offerCount = researched.reduce((count: number, row: any) => count + row.offers.length, 0);
      return {
        detail: `Sourcing Finder refreshed ${candidates.length} recent-sales candidates and checked ${researched.length} against configured sources (${offerCount} offers). No purchases were made.`,
        sourcingResults: researched,
        ...(candidates.length
          ? {
              approvals: [
                {
                  type: "sourcing_review",
                  title: "Review sourcing candidates",
                  summary: `${candidates.length} candidates; ${offerCount} source offers. Prices are included only when returned by the source.`,
                  href: "/sourcing",
                },
              ],
            }
          : {}),
      };
    },
    connection_keeper: async () => {
      // Auto-reconnect first: refresh tokens before they expire overnight and
      // report what was fixed; consent-needed platforms land in the snapshot
      // as broken and surface below as one reconnect card each.
      let auto: any = null;
      try {
        const { refresh, morningLine } = require("../../../lib/buddy/autoReconnect");
        auto = morningLine(await refresh(db, tenantId, { request: fetch }));
      } catch {
        auto = "";
      }
      const snapshot = await fetch(`${process.env.SUPABASE_URL}/functions/v1/connection-keeper`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}`,
          "Content-Type": "application/json",
        },
        body: "{}",
        signal: AbortSignal.timeout(15000),
      });
      if (!snapshot.ok) throw new Error(`Connection Keeper snapshot failed (HTTP ${snapshot.status}).`);
      const health: any = await getConnectionHealth(tenantId, process.env, undefined as any);
      const needsYou = health?.whatNeedsMe || [];
      const channels = Array.isArray(health?.channels) ? health.channels : [];
      const okCount = channels.filter((c: any) => c.status === "ok" || c.status === "connected").length;
      const brokenCount = channels.filter((c: any) => c.status && !["ok", "connected", "not_used"].includes(c.status)).length;
      if (!dryRun) {
        try {
          const { sendConnectionKeeperPhoneAlerts, isPostingKeeperId } = require("../../../lib/connectionKeeperAlerts");
          // Posting logins are alerted only from Step 2's real checks. The
          // generic snapshot can be stale or refer to a different social login.
          const nonPosting = (id: any) => !isPostingKeeperId(id);
          const alertCandidates = [
            ...channels.filter((c: any) => nonPosting(c.id)).map((c: any) => ({ id: c.id, label: c.label, status: c.status, detail: c.detail })),
            ...needsYou.filter((n: any) => nonPosting(n.checkId || n.id)).map((n: any) => ({ id: n.checkId || n.id, label: n.label, status: n.status, detail: n.text })),
          ];
          await sendConnectionKeeperPhoneAlerts(alertCandidates, { env: process.env });
        } catch { /* phone alert failure never stops Morning Run */ }
      }
      return {
        detail: `${auto ? `${auto} ` : ""}${
          needsYou.length
            ? `${needsYou.length} connection issue${needsYou.length === 1 ? "" : "s"} need attention.`
            : "Connection Keeper refreshed account health."
        }`.trim(),
        connectionCounts: { ok: okCount, broken: brokenCount || needsYou.length },
        ...(needsYou.length
          ? {
              approvals: needsYou.map((item: any) => ({
                type: "connection",
                title: item.label || "Reconnect an account",
                summary: item.text || "Review connection health",
                href: item.reconnectUrl || "/connected-accounts",
              })),
            }
          : {}),
      };
    },
    ads: async () => {
      const { service } = require("../../../lib/ads/service");
      const { generateText } = require("../../../lib/assistant/providerRouter");
      const orders = await deps.listOrders(new Date(Date.now() - 400 * 86400000).toISOString());
      return service(tenantId, db).morning(orders, generateText, recordLesson, { dryRun });
    },
    // Daily read of eBay Finances (fees, label costs, refunds) into the cache, plus sold-row matching.
    // A missing permission is a plain skip with a one-tap reconnect on the needs-you list.
    ebay_finances: async () => {
      const t: any = await token();
      return syncEbayFinances({ db, tenantId, token: t.token, skipReason: t.skip, dryRun });
    },
    // True profit from cached data only (no eBay call): last completed week and the last 7 days.
    true_profit: async () => {
      const now = Date.now();
      const truth = await loadTrueProfit(db, tenantId, { now });
      const weeks = groupByWeek(truth.rows, timezone);
      const lastFull = weeks.find((w: any) => w.end <= runDate) || null;
      const cutoff = now - 7 * 86400000;
      const week7 = truth.rows.filter((r: any) => Date.parse(r.soldAt || "") >= cutoff);
      const net7 = Math.round(week7.reduce((sum: number, r: any) => sum + r.net, 0) * 100) / 100;
      const incomplete = week7.filter((r: any) => !r.complete).length;
      const parts = [];
      parts.push(
        lastFull
          ? periodText(`Week of ${lastFull.start}`, { net: lastFull.net, sales: lastFull.orders, incomplete: lastFull.incomplete })
          : "No completed week of true profit yet.",
      );
      parts.push(periodText("Last 7 days", { net: net7, sales: week7.length, incomplete }));
      if (truth.financeStatus !== "ok")
        parts.push("eBay fees are not current: the Finances read has not succeeded yet.");
      return {
        detail: parts.join(" "),
        trueProfit: { lastFullWeek: lastFull, last7Days: { net: net7, sales: week7.length, incomplete }, weeks: weeks.slice(0, 8), financeStatus: truth.financeStatus },
      };
    },
    card_value: async () => {
      if (dryRun) return { status: "skipped", detail: "Dry run: no TCGCSV requests or Card Vault writes were made." };
      try {
        const { data: owner, error: ownerError } = await db.from("tenant_members")
          .select("user_id")
          .eq("tenant_id", tenantId)
          .eq("role", "owner")
          .limit(1)
          .maybeSingle();
        if (ownerError || !owner?.user_id) throw new Error("owner lookup unavailable");
        const { syncCardValues } = require("../../../lib/cardValue/snapshot");
        const { createTcgCsvClient } = require("../../../lib/cardValue/source");
        const result = await syncCardValues({ db, userId: owner.user_id, tcgcsv: createTcgCsvClient(), snapshotDate: runDate });
        if (result.status === "skipped") return { status: "skipped", detail: result.reason };
        return {
          detail: `TCGCSV Card Vault value sync ${result.status}: ${result.counted || 0} cards counted, ${result.notCounted || 0} not counted${result.failedGroups ? `; ${result.failedGroups} set group(s) unavailable` : ""}. Market values never change customer-entered prices.`,
        };
      } catch (error) {
        // Do not let the existing runner's automatic retry create a second TCGCSV sync attempt today.
        return { status: "skipped", detail: `Card value sync did not complete (${error instanceof Error ? error.message.slice(0, 120) : "unknown reason"}); other Morning Run steps continue.` };
      }
    },
    weekly_profit: async () => weeklyStep(db, tenantId, runDate, timezone, history),
    morning_message: async () => {
      const { result } = (await runTool("morning_money", {}, deps)) as any;
      const {
        readLastInventorySync,
        readLastSyncReport,
        formatSyncProof,
        formatSyncReportLine,
      } = require("../../../lib/buddy/syncProof");
      const keeperStep = (await db
        .from("connection_keeper_status")
        .select("status")
        .then((r: any) => r.data || [])
        .catch(() => [])) as any[];
      const okCount = keeperStep.filter((r) => r.status === "ok" || r.status === "connected").length;
      const brokenCount = keeperStep.filter((r) => r.status && r.status !== "ok" && r.status !== "connected").length;
      const syncProof = formatSyncProof({
        sync: readLastInventorySync(),
        connections: { ok: okCount, broken: brokenCount },
      });
      const syncReportLine = formatSyncReportLine(readLastSyncReport());
      const baseDetail = result?.message || result?.summary || JSON.stringify(result).slice(0, 1200);
      return {
        detail: `${baseDetail}\n${syncProof}\n${syncReportLine}`.trim(),
        syncProof,
        syncReportLine,
        morningMessage: result,
      };
    },
  };
  return { steps };
}

/** One full run over the scheduled steps. Dry-run: no writes, no sends, no spend. */
export async function executeMorningRun({
  db,
  tenantId,
  runDate,
  timezone,
  dryRun = false,
  deps = null,
}: RunContext) {
  const recordLesson = dryRun
    ? async () => ({ added: null })
    : async (lesson: any) => {
        const saved = saveLesson(lesson);
        if (saved.added) await forwardLesson(saved.added);
        return saved;
      };
  const { steps } = buildMorningSteps({
    db: dryRun ? noWriteDb(db) : db,
    tenantId,
    runDate,
    timezone,
    dryRun,
    deps: deps || depsForTenant(tenantId),
    recordLesson,
  });
  return runMorningRun({
    steps,
    loadLessons: async () => loadLessons(),
    saveLesson: recordLesson,
  });
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  // Vercel cron sends GET; the existing command-line scheduler sends POST.
  if (req.method !== "POST" && req.method !== "GET") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const secret = process.env.CRON_SECRET || process.env.MORNING_RUN_SECRET;
  const supplied = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (!secret || !constantTimeEqual(supplied, secret))
    return res.status(401).json({ ok: false, error: "Unauthorized" });
  const timezone = process.env.MORNING_RUN_TIMEZONE || "America/New_York";
  const tenantId = process.env.PLATFORM_OWNER_TENANT_ID;
  if (!tenantId || !process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY)
    return res
      .status(503)
      .json({ ok: false, error: "Morning Run storage or owner tenant is not configured." });
  const localParts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date());
  const local = Object.fromEntries(localParts.map((part) => [part.type, part.value]));
  const runDate = `${local.year}-${local.month}-${local.day}`;

  // Dry-run: the same steps, zero writes, zero sends, zero spend, zero label
  // buys. Bypasses the 6 a.m. gate so it can be checked any time, and claims
  // nothing — it changes no stored report.
  if (req.query?.dryRun === "1" || process.env.MORNING_RUN_DRY_RUN === "1") {
    const report = await executeMorningRun({
      db: createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY),
      tenantId,
      runDate,
      timezone,
      dryRun: true,
    });
    return res.status(200).json({ ok: true, dryRun: true, report });
  }

  // The PC asks with catchUp=1: when it was off at 6, the run starts once it is on.
  if (!isRunTime(local.hour, req.query?.catchUp === "1"))
    return res
      .status(200)
      .json({ ok: true, skipped: true, reason: "Outside the configured local 6 a.m. run window." });

  const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
  const { data: claim, error: claimError } = await db
    .from("morning_run_reports")
    .insert({ tenant_id: tenantId, run_date: runDate, status: "running", report: {} })
    .select("id")
    .single();
  if (claimError) {
    if (claimError.code === "23505") {
      const { data } = await db
        .from("morning_run_reports")
        .select("report,status,run_date")
        .eq("tenant_id", tenantId)
        .eq("run_date", runDate)
        .maybeSingle();
      return res
        .status(200)
        .json({ ok: true, duplicate: true, report: data?.report || null, status: data?.status || "running" });
    }
    return res.status(503).json({ ok: false, error: "Could not claim the daily Morning Run." });
  }

  try {
    const report = await executeMorningRun({ db, tenantId, runDate, timezone });
    try {
      const { reviewSkillUpgrades } = await import("../../../lib/buddy/skillReview");
      const learning = await reviewSkillUpgrades({ tenantId, db });
      report.steps.push({ id: "buddy_skill_learning", status: learning.skipped ? "skipped" : "completed", detail: learning.skipped ? learning.reason : `${learning.proposals.length} skill upgrade proposal(s) saved for Josh to approve.` });
    } catch {
      report.steps.push({ id: "buddy_skill_learning", status: "skipped", detail: "Local Ollama or Buddy memory storage was unavailable; no skill was changed." });
    }
    const { error } = await db
      .from("morning_run_reports")
      .update({
        status: report.steps.some((step: any) => step.status === "failed")
          ? "completed_with_failures"
          : "completed",
        report,
      })
      .eq("id", claim.id)
      .eq("tenant_id", tenantId);
    if (error) throw new Error("Morning Run finished but its summary could not be saved.");
    const { postLoungeActivity } = require("../../../lib/buddy/loungeActivity");
    const syncProofStep = report.steps.find((s: any) => s.id === "morning_message");
    void postLoungeActivity({
      source: "bosslisters-morning-run",
      kind: "morning_run",
      title: `Morning Run: ${report.summary?.done || 0} done, ${report.summary?.failed || 0} failed`,
      text: String(syncProofStep?.syncProof || syncProofStep?.detail || "Morning Run completed.").slice(0, 500),
      outcome: report.summary?.failed ? "failed" : "worked",
      at: report.completedAt || new Date().toISOString(),
      link: "/buddy-live",
    });
    return res.status(200).json({ ok: true, report });
  } catch (error: any) {
    await db
      .from("morning_run_reports")
      .update({ status: "failed", report: { error: String(error?.message || error).slice(0, 200) } })
      .eq("id", claim.id)
      .eq("tenant_id", tenantId);
    return res.status(500).json({ ok: false, error: "Morning Run report could not be saved." });
  }
}
