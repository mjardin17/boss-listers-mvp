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
const { getConnectionHealth } = require("../connectionKeeper");
const { readConnectionKeeperAlerts } = require("../connectionKeeperAlerts");
const { loadConnectionProof } = require("../connectionProof");
const { refresh: autoReconnectRefresh } = require("./autoReconnect");
const {
  listSites: listSigninSites,
  getSite: getSigninSite,
  checkSite: checkSigninSite,
  setSiteStatus: saveSigninSiteStatus,
  ensureInitialized: ensureSigninInitialized,
} = require("../signinSites");
const { PACE_MS: SIGNIN_PACE_MS } = require("../signinWatcher");
const { API_CONNECTORS } = require("../channels/registry");
const socialMediaAuth = require("../socialMediaAuth");
const { checkSocialAccount } = require("../socialAccountHealth");
const pinterestTenant = require("../pinterestTenant");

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
    getConnectionHealth: () =>
      getConnectionHealth(tenantId, process.env, userId, { persist: false, includeSocial: true }),
    loadConnectionProof: () => loadConnectionProof(tenantId, userId, { env: process.env }),
    listSocialAccountStatuses: async () => {
      const ids = Object.keys(socialMediaAuth.OAUTH_CONFIGS);
      return Promise.all(
        ids.map(async (id) => {
          const res = await checkSocialAccount(id, {
            env: process.env,
            tenantId,
            userId,
            allowSharedSettings: Boolean(isOwner),
            live: true,
          });
          return {
            id,
            status: res.status,
            detail: res.detail,
            identifier: res.identifier || null,
            expiresAt: res.expiresAt || null,
            daysLeft: res.daysLeft ?? null,
          };
        }),
      );
    },
    getPinterestStatusSummary: async () => {
      try {
        const stored = await pinterestTenant.getPinterestCredentials(tenantId);
        if (!stored) {
          const envToken = isOwner ? String(process.env.PINTEREST_ACCESS_TOKEN || process.env.PINTEREST_TOKEN || "").trim() : "";
          if (!envToken) return { status: "not_connected", detail: "Pinterest is not connected yet." };
          try {
            const profile = await pinterestTenant.pinterestProfile(envToken, { apiBase: "https://api.pinterest.com/v5" });
            return {
              status: "connected",
              accountIdentifier: profile.username ? `@${profile.username}` : null,
              selectedBoardId: process.env.PINTEREST_BOARD_ID || null,
              selectedBoardName: null,
              detail: `Pinterest is connected as @${profile.username || "account"} (env token).`,
            };
          } catch {
            return { status: "expired", detail: "Saved Pinterest token was rejected. Tap Reconnect to sign in with OAuth." };
          }
        }
        const credentials = await pinterestTenant.refreshPinterestCredentialsIfNeeded(tenantId);
        const profile = await pinterestTenant.pinterestProfile(credentials.accessToken, pinterestTenant.pinterestEnvironment());
        const now = Date.now();
        const refreshExp = Number(credentials.refreshTokenExpiresAt || 0);
        const accessExp = Number(credentials.expiresAt || 0);
        const soonWindow = pinterestTenant.REFRESH_EARLY_WINDOW_MS || 3 * 86400000;
        const expiringAt = refreshExp > 0 ? refreshExp : (!credentials.refreshToken && accessExp > 0 ? accessExp : 0);
        const expiringSoon = expiringAt > now && expiringAt <= now + soonWindow;
        const daysLeft = expiringSoon ? Math.max(1, Math.ceil((expiringAt - now) / 86400000)) : null;
        return {
          status: expiringSoon ? "expiring_soon" : "connected",
          accountIdentifier: profile.username ? `@${profile.username}` : stored.accountIdentifier || null,
          selectedBoardId: credentials.selectedBoardId || null,
          selectedBoardName: credentials.selectedBoardName || null,
          expiresAt: accessExp ? new Date(accessExp).toISOString() : null,
          daysLeft,
          detail: expiringSoon
            ? `Pinterest is connected, expiring in ${daysLeft} day${daysLeft === 1 ? "" : "s"}.`
            : `Pinterest is connected${credentials.selectedBoardName ? ` (board: ${credentials.selectedBoardName})` : credentials.selectedBoardId ? " (board saved)" : " — pick a default board"}.`,
        };
      } catch (err: any) {
        return { status: "expired", detail: err?.message || "Pinterest check failed." };
      }
    },
    testChannelConnection: async (channel: string) => {
      if (channel === "whatnot") {
        return API_CONNECTORS.whatnot.testTenantConnection(tenantId);
      }
      const connector = API_CONNECTORS[channel];
      if (!connector) throw new Error(`Unknown or non-API channel: ${channel}`);
      if (tenantId && typeof connector.testTenantConnection === "function") {
        return connector.testTenantConnection(tenantId);
      }
      if (typeof connector.testConnection === "function") {
        return connector.testConnection();
      }
      return connector.getConnectionStatus();
    },
    autoReconnectRefresh: async (opts: { platforms?: string[]; socialPlatforms?: string[] } = {}) => {
      const db =
        process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
          ? createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)
          : null;
      return autoReconnectRefresh(db, tenantId, {
        userId,
        request: fetch,
        ...opts,
      });
    },
    listSigninSites: async () => {
      await ensureSigninInitialized();
      return listSigninSites();
    },
    getSigninSite: async (siteId: string) => {
      await ensureSigninInitialized();
      return getSigninSite(siteId);
    },
    checkSigninSite: (site: any) => checkSigninSite(site),
    saveSigninSiteStatus: (siteId: string, status: string) => saveSigninSiteStatus(siteId, status),
    signinCheckPaceMs: SIGNIN_PACE_MS,
    listPinterestBoards: async () => {
      const credentials = await pinterestTenant.refreshPinterestCredentialsIfNeeded(tenantId);
      if (!credentials?.accessToken) {
        return { connected: false, boards: [], selectedBoardId: null, error: "Connect Pinterest before managing boards." };
      }
      const { apiBase } = pinterestTenant.pinterestEnvironment();
      const response = await fetch(`${apiBase}/boards?page_size=100`, {
        headers: { Authorization: `Bearer ${credentials.accessToken}`, "Content-Type": "application/json" },
        signal: AbortSignal.timeout(15_000),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || data.error?.message || `Pinterest API returned HTTP ${response.status}.`);
      const boards = (data.items || data.data || []).map((board: any) => ({
        id: String(board.id),
        name: board.name,
        description: board.description || "",
        privacy: board.privacy || "PUBLIC",
      }));
      return {
        connected: true,
        boards,
        selectedBoardId: credentials.selectedBoardId || null,
        selectedBoardName: credentials.selectedBoardName || null,
      };
    },
    selectPinterestBoard: async (boardId: string) => {
      const credentials = await pinterestTenant.refreshPinterestCredentialsIfNeeded(tenantId);
      if (!credentials?.accessToken) {
        return { ok: false, error: "Connect Pinterest before managing boards." };
      }
      const { apiBase } = pinterestTenant.pinterestEnvironment();
      const response = await fetch(`${apiBase}/boards/${encodeURIComponent(boardId)}`, {
        headers: { Authorization: `Bearer ${credentials.accessToken}`, "Content-Type": "application/json" },
        signal: AbortSignal.timeout(15_000),
      });
      const listed = await response.json().catch(() => ({}));
      if (!response.ok || !listed.id || String(listed.id) !== boardId) {
        return { ok: false, error: listed.message || "That board could not be verified for this account." };
      }
      const updated = { ...credentials, selectedBoardId: boardId, selectedBoardName: listed.name || null };
      await pinterestTenant.storePinterestCredentials(tenantId, credentials.connectedBy || userId, updated);
      return { ok: true, selectedBoardId: boardId, boardName: listed.name || null };
    },
    readKeyKeeperAlerts: async () => (isOwner ? readConnectionKeeperAlerts(process.env) : []),
    runConnectionChecker: isOwner
      ? async () => {
          const { executeChecker } = await import("../../pages/api/checker");
          return executeChecker(tenantId, userId || "", true);
        }
      : undefined,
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
