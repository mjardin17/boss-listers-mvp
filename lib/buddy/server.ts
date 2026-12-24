// lib/buddy/server.ts
// Real data for the buddy: the signed-in tenant's products and orders.

import type { BuddyDeps } from "./tools";
import { listItems } from "../intake/store";
import { listGroupDrafts } from "../intake/groupDrafts";
import { readEbayPolicies } from "../intake/ebayDraft";

const { createClient } = require("@supabase/supabase-js");
const { listStock, getProductForCommercial } = require("../supabaseInventory");
const { fetchSoldComps } = require("../compsIntelligence");
const {
  listDrafts,
  createDraft,
  getDraft,
  markReadyForReview,
  markDeclined,
  scheduleDraft,
  updateDraftStatus,
} = require("../videoDraft");
const { listVideoLinks } = require("../videoTracking");
const { listChannels, getCategoryMapping } = require("../channelVideos");
const { probeBackgrounds } = require("../stockCommercialRegistry");
const { readBannerSettings, saveBannerSettings } = require("../stockBannerSettings");
const { listStyles, saveStyle, deleteStyle } = require("../stockStyleSettings");
const { resolveSiteConnections, previewSiteVariantPost } = require("../videoSiteVariants");
const { makeCommercial } = require("../commercialMaker");
const { getSavedWeeklyCalendar, buildWeeklyCalendarDrafts } = require("../weeklyVideoCalendar");
const {
  isOwnerTenant,
  makeListingKey,
  listVideosForListing,
  createVideoJobStore,
  presentJob,
  previewListingVideo,
  pollEbayListingVideoJob,
} = require("../ebayListingVideo");
const shelfline = require("../shelflineClient");
const { generateWeeklyMissionForTenant } = require("../weeklyMission");
const { getMissionRecord } = require("../weeklyMissionStore");
const { savedShippingPolicyId, saveShippingPolicyId } = require("../ebaySettings");
const { ebayMatches, ebayItemSetup } = require("../itemPriceSearch");
const {
  listDrafts: listVariationDrafts,
  loadDraft: loadVariationDraft,
  createDraftsDb,
} = require("../variationDrafts");

export function depsForTenant(tenantId: string, options: { userId?: string } = {}): BuddyDeps {
  const userId = options.userId || null;
  const isOwner = isOwnerTenant(tenantId, process.env);
  return {
    listProducts: () => listStock(tenantId),
    listLoungeItems: async () => listItems(tenantId),
    listGroupDrafts: async () => listGroupDrafts(tenantId),
    listVariationDrafts: async () => {
      try {
        return await listVariationDrafts(createDraftsDb(tenantId), tenantId);
      } catch {
        return [];
      }
    },
    loadVariationDraft: async (parentSku: string) => {
      try {
        return await loadVariationDraft(createDraftsDb(tenantId), parentSku);
      } catch {
        return null;
      }
    },
    findEbayMatches: (query: string) => ebayMatches(query),
    fetchEbayItemSetup: (itemId: string) => ebayItemSetup(itemId),
    getSavedShippingPolicyId: () => savedShippingPolicyId(tenantId),
    saveShippingPolicyId: (policyId: string) => saveShippingPolicyId(tenantId, policyId),
    readEbayPolicies: () => readEbayPolicies(tenantId),
    listVideoDrafts: async () => listDrafts(tenantId, 200),
    listVideoLinks: async () => listVideoLinks({ tenantId }),
    probeStockBackgrounds: () => probeBackgrounds(),
    readStockBanner: () => readBannerSettings(tenantId),
    saveStockBanner: (banner: any) => saveBannerSettings(tenantId, banner),
    listStockStyles: () => listStyles(tenantId),
    saveStockStyle: (style: any) => saveStyle(tenantId, style),
    deleteStockStyle: (styleId: string) => deleteStyle(tenantId, styleId),
    listVideoChannels: () => listChannels(),
    getVideoCategoryMapping: () => getCategoryMapping(),
    createVideoDraft: (input: any) =>
      createDraft({
        ...input,
        tenantId,
        ownerUserId: userId,
      }),
    getVideoDraft: async (id: string) => {
      const draft = await getDraft(id);
      return draft && draft.tenantId === tenantId ? draft : null;
    },
    approveVideoDraft: async (id: string) => {
      const draft = await getDraft(id);
      if (!draft || draft.tenantId !== tenantId) return null;
      return markReadyForReview(id);
    },
    declineVideoDraft: async (id: string, reason?: string) => {
      const draft = await getDraft(id);
      if (!draft || draft.tenantId !== tenantId) return null;
      return markDeclined(id, reason);
    },
    scheduleVideoDraft: async (id: string, scheduledFor: string | null) => {
      const draft = await getDraft(id);
      if (!draft || draft.tenantId !== tenantId) return null;
      return scheduleDraft(id, scheduledFor);
    },
    updateVideoDraft: async (id: string, updates: Record<string, any>) => {
      const draft = await getDraft(id);
      if (!draft || draft.tenantId !== tenantId) return null;
      return updateDraftStatus(id, updates);
    },
    resolveVideoSiteConnections: (draft: any) =>
      resolveSiteConnections({ userId, isOwner, draft, env: process.env }),
    previewVideoSiteVariant: (variant: any, draft: any) =>
      previewSiteVariantPost(variant, draft, { env: process.env }),
    makeLocalCommercial: async (sku: string) => {
      const product = await getProductForCommercial(tenantId, sku);
      return makeCommercial(product);
    },
    getSavedVideoCalendar: (weekStart: string) => getSavedWeeklyCalendar(tenantId, weekStart),
    buildWeeklyVideoCalendar: (input: any) =>
      buildWeeklyCalendarDrafts({
        ...input,
        tenantId,
        ownerUserId: userId,
      }),
    listEbayListingVideos: async (listing: any) => {
      const store = createVideoJobStore();
      const listingKey = makeListingKey(listing);
      const videos = listVideosForListing(listing, { tenantId, isOwner });
      const latestJob = listingKey ? await store.getLatestForListing(tenantId, listingKey, listing) : null;
      return { listingKey, videos, job: presentJob(latestJob) };
    },
    previewEbayListingVideo: ({ listing, videoPath }: { listing: any; videoPath: string }) =>
      previewListingVideo({ listing, videoPath, tenantId, isOwner }),
    pollEbayListingVideo: ({ listing, idempotencyKey }: { listing: any; idempotencyKey?: string }) =>
      pollEbayListingVideoJob({ tenantId, listing, idempotencyKey, store: createVideoJobStore() }),
    listShelflineStats: async () => {
      try {
        await shelfline.loadStoredSettingsIntoEnv();
        const result = await shelfline.getStats();
        return result.ok ? result.stats : [];
      } catch {
        return [];
      }
    },
    getWeeklyMission: async () => {
      const { mission } = await generateWeeklyMissionForTenant({ tenantId });
      const record = getMissionRecord(tenantId, mission.weekStart);
      return { mission, record };
    },
    priceCheck: async (title: string) => {
      const sold = await fetchSoldComps({ query: title, source: "buddy_chat_price_check", stage: "title_similarity_lookup" });
      const prices = (sold?.items || []).map((item: any) => Number(item.price)).filter((n: number) => Number.isFinite(n) && n > 0).sort((a: number,b: number) => a-b);
      return { source: sold?.provider || null, soldCount: sold?.count || 0, medianSold: prices.length ? prices[Math.floor(prices.length/2)] : sold?.range?.midpoint || null, sampleUrls: (sold?.sourceUrls || []).slice(0,5), items: (sold?.items || []).slice(0,5).map((item:any)=>({title:item.title,price:item.price,dateSold:item.dateSold,url:item.url})) };
    },
    listOrders: async (sinceIso: string) => {
      const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
      const { data, error } = await supabase
        .from("orders").select("*, order_items(*)").eq("tenant_id", tenantId)
        .or(`sold_at.gte.${sinceIso},and(sold_at.is.null,created_at.gte.${sinceIso})`)
        .order("sold_at", { ascending: false, nullsFirst: false }).order("created_at", { ascending: false }).limit(200);
      if (error) throw new Error(error.message);
      return data || [];
    },
  };
}
