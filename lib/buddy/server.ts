// lib/buddy/server.ts
// Real data for the buddy: the signed-in tenant's products and orders.

import type { BuddyDeps } from "./tools";
import { generateText } from "../assistant/providerRouter";
import { listItems } from "../intake/store";
import { listGroupDrafts } from "../intake/groupDrafts";
import { readEbayPolicies } from "../intake/ebayDraft";

const { writeSpokenScript } = require("../voiceScriptWriter");
const { synthesizeVoiceover } = require("../freeVoice");
const { buildTimedCaptions } = require("../captions");

const { createClient } = require("@supabase/supabase-js");
const { listStock, getStockItem, getProductForCommercial, updateStockItem, syncToFacebook, syncToInstagram } = require("../supabaseInventory");
const { fetchSoldComps } = require("../compsIntelligence");
const { removeBackground: removePhotoBackgroundLocal } = require("../backgroundRemoval");
const { isPhotoBackgroundId, applyPhotoBackground } = require("../photoBackgrounds");
const { applyPhotoEdit, normalizePhotoEdit, isIdentityEdit } = require("../photoEdits");
const {
  InventorySyncService,
  runEbayInventorySync,
  runShopifyInventorySync,
  runWhatnotInventorySync,
} = require("../inventorySyncService");
const { getScheduleStatus } = require("../stockSyncScheduler");
const { readLastSyncReport } = require("./syncProof");
const { getTrialStatus, assertTrialAvailable, recordTrialAction } = require("../trial/trialGate");
const { loadTrueProfit, feedProfit, groupByWeek } = require("../trueProfit");
const { readUnsureMatches, decideSaleMatch } = require("../ebayFinances");
const { readBuyList } = require("../costSuggestions");
const { rest: supabaseRest } = require("../supabaseRest");
const { DEFAULT_STOCK_ALERT_THRESHOLD } = require("../stockAlerts");
const { pricing: pricingService } = require("./pricingReview");
const shippingSaver = require("./shippingSaver");
const { localDateKey } = require("../readOnlyFeed");
const { ShopifyConnector } = require("../channels/apiConnectors");
const {
  getMissionRecord,
  approveMission,
  declineMission,
} = require("../weeklyMissionStore");
const { createDraftsForMission } = require("../weeklyMissionDrafts");
const {
  listDrafts,
  createDraft,
  getDraft,
  markReadyForReview,
  markDeclined,
  scheduleDraft,
  updateDraftStatus,
  setDraftYouTubeChannel,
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
  previewVideoDraftForEbay,
  pollVideoDraftEbayStatus,
} = require("../ebayListingVideo");
const shelfline = require("../shelflineClient");
const { generateWeeklyMissionForTenant } = require("../weeklyMission");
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
const tokenManager = require("../tokenManager");

export function depsForTenant(tenantId: string, options: { userId?: string; role?: string } = {}): BuddyDeps {
  const userId = options.userId || null;
  const isOwner = isOwnerTenant(tenantId, process.env);
  return {
    tenantId,
    listProducts: () => listStock(tenantId),
    searchStockPhotosForSku: async (sku: string) => {
      const item = await getStockItem(tenantId, sku);
      if (!item) return { ok: false, error: "Item not found" };
      return require("../stockPhotoFinder").searchStockPhotos(item);
    },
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
        generateText,
        tenantId,
        ownerUserId: userId,
      }),
    writeSpokenScript: (input: any) =>
      writeSpokenScript({
        ...input,
        generateText,
      }),
    synthesizeVoiceover: (input: any) => synthesizeVoiceover(input),
    buildTimedCaptions: (input: any) => buildTimedCaptions(input),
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
    setVideoDraftChannel: async (id: string, channelId: string) => {
      const draft = await getDraft(id);
      if (!draft || draft.tenantId !== tenantId) return { ok: false, error: "Video draft not found." };
      try {
        const updated = await setDraftYouTubeChannel(id, channelId, { source: "manual" });
        return { ok: true, draft: updated };
      } catch (e: any) {
        return { ok: false, error: String(e?.message || "Could not set the YouTube channel.").slice(0, 300) };
      }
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
    previewVideoDraftForEbay: ({ draftId, listingOverride }: { draftId: string; listingOverride?: any }) =>
      previewVideoDraftForEbay({ draftId, tenantId, listingOverride, isOwner }),
    pollVideoDraftEbayStatus: ({
      draftId,
      idempotencyKey,
      listingOverride,
    }: {
      draftId: string;
      idempotencyKey?: string;
      listingOverride?: any;
    }) =>
      pollVideoDraftEbayStatus({
        draftId,
        tenantId,
        idempotencyKey,
        listingOverride,
        store: createVideoJobStore(),
      }),
    readSocialAccountChecks: () =>
      require("../socialAccountProbes").readStoredAccountChecks({
        env: process.env,
        tenantId: process.env.PLATFORM_OWNER_TENANT_ID || tenantId,
      }),
    runSocialAccountChecks: isOwner
      ? async () => {
          const { report, alerts } = await require("../connectionKeeperAlerts").runPostingAccountPhoneCheck({ env: process.env, userId, tenantId });
          return { ...report, alerts };
        }
      : null,
    readPostingPhoneAlerts: isOwner
      ? async () => require("../connectionKeeperAlerts").readPostingPhoneAlertHistory({ env: process.env })
      : undefined,
    runPostingPhoneAlerts: isOwner
      ? async () => require("../connectionKeeperAlerts").runPostingAccountPhoneCheck({ env: process.env, userId, tenantId })
      : undefined,
    loadConnectionKeyStatuses: () =>
      require("../connectionKeyVault").listSiteKeyStatuses({ env: process.env, userId }),
    keyStationAction: isOwner
      ? async (action: string, payload: Record<string, unknown>) => {
          const station = require("../keyStation").station;
          const ownerTenantId = process.env.PLATFORM_OWNER_TENANT_ID || tenantId;
          if (action === "start") {
            return station.start({
              siteId: String(payload.siteId || ""),
              mode: String(payload.mode || "signin"),
              userId,
              tenantId: ownerTenantId,
              email: "",
            });
          }
          if (action === "continue") return station.continueRun();
          return station.status({ userId, tenantId: ownerTenantId });
        }
      : undefined,
    retestConnectionKey: isOwner
      ? async (siteId: string) => require("../connectionKeyVault").retestSiteKey({ env: process.env, userId, siteId })
      : null,
    getConnectionHealth: () =>
      getConnectionHealth(tenantId, process.env, userId, { persist: false, includeSocial: true }),
    loadConnectionProof: () => loadConnectionProof(tenantId, userId, { env: process.env }),
    userId: userId || undefined,
    listYouTubeChannels: async () => {
      if (!userId) return [];
      return require("../supabaseCredentials").listYouTubeChannels(process.env, userId);
    },
    startYouTubeChannelConnection: async () => {
      if (!userId) return { authUrl: null, error: "No signed-in user." };
      const localPort = String(process.env.HOST || "").match(/^(?:localhost|127\.0\.0\.1):(\d{2,5})$/);
      const returnTag = localPort ? `.lh${localPort[1]}` : "";
      const state = `${tokenManager.generateState()}.buddy.${returnTag}.${userId}`;
      await tokenManager.storeOAuthState(
        {
          SUPABASE_URL: process.env.SUPABASE_URL,
          SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
          SECRET_KEY: process.env.SECRET_KEY,
        },
        state,
        "youtube",
        600,
      );
      const authUrl = socialMediaAuth.getAuthorizationUrl("youtube", state);
      return { authUrl };
    },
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
      const data = await pinterestTenant.getPinterestConnectionStatus(tenantId, { allowEnv: Boolean(isOwner) });
      return {
        status: data.live?.status || (data.connected ? "connected" : "not_connected"),
        detail: data.live?.detail || data.warning?.detail || (data.connected ? "Pinterest is connected." : "Pinterest is not connected yet."),
        accountIdentifier: data.accountIdentifier || null,
        selectedBoardId: data.selectedBoardId || null,
        selectedBoardName: data.selectedBoardName || null,
        expiresAt: data.expiresAt || null,
        daysLeft: data.daysLeft ?? null,
        reasonCode: data.reasonCode || null,
        fixUrl: data.fixUrl || data.warning?.fixUrl || null,
      };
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
      try { return await pinterestTenant.listPinterestBoards(tenantId); }
      catch (error: any) {
        const failure = pinterestTenant.pinterestFailure(error, "Pinterest boards could not be read. Try again shortly.");
        return { connected: false, boards: [], selectedBoardId: null, error: failure.detail, reasonCode: failure.reasonCode, fixUrl: failure.fixUrl };
      }
    },
    selectPinterestBoard: async (boardId: string) => {
      if (options.role && options.role !== "owner") return { ok: false, error: "Only the workspace owner can manage Pinterest boards." };
      try { return await pinterestTenant.selectPinterestBoard(tenantId, boardId, { userId }); }
      catch (error: any) {
        const failure = pinterestTenant.pinterestFailure(error, "Pinterest board could not be saved. Try again shortly.");
        return { ok: false, error: failure.detail, reasonCode: failure.reasonCode, fixUrl: failure.fixUrl };
      }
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
    approveWeeklyMission: async () => {
      const { mission, inputs } = await generateWeeklyMissionForTenant({ tenantId });
      const res = await approveMission({
        tenantId,
        mission,
        onApprovedDrafts: async ({ mission: approvedMission }: { mission: any }) =>
          createDraftsForMission({
            mission: approvedMission,
            tenantId,
            ownerUserId: userId,
            products: inputs.products,
            channels: inputs.channels,
          }),
      });
      return {
        mission,
        record: res.record,
        boardSynced: res.boardSynced,
        drafts: res.record?.drafts || null,
        message: res.message,
      };
    },
    declineWeeklyMission: async () => {
      const { mission } = await generateWeeklyMissionForTenant({ tenantId });
      const res = declineMission({ tenantId, mission });
      return { mission, record: res.record, message: res.message };
    },
    getOrderById: async (orderId: string) => {
      const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
      const { data: byId } = await supabase
        .from("orders")
        .select("*, order_items(*)")
        .eq("id", orderId)
        .eq("tenant_id", tenantId)
        .maybeSingle();
      if (byId) return byId;
      const { data: byMarket } = await supabase
        .from("orders")
        .select("*, order_items(*)")
        .eq("marketplace_order_id", orderId)
        .eq("tenant_id", tenantId)
        .maybeSingle();
      return byMarket || null;
    },
    loadTrueProfit: async (opts?: { days?: number }) => {
      const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
      const [truth, unsure] = await Promise.all([
        loadTrueProfit(db, tenantId, { now: Date.now(), ...(opts?.days ? { days: opts.days } : {}) }),
        readUnsureMatches(db, tenantId).catch(() => []),
      ]);
      const timezone = process.env.MORNING_RUN_TIMEZONE || "America/New_York";
      return {
        financeStatus: truth.financeStatus,
        financeDetail: truth.financeDetail,
        weeks: groupByWeek(truth.rows, timezone).slice(0, 8),
        sales: truth.rows.slice(0, 40).map((r: any) => ({
          key: r.key,
          orderId: r.orderId,
          site: r.site,
          soldAt: r.soldAt,
          title: r.title,
          units: r.units,
          ...feedProfit(r),
        })),
        unsure: unsure.map((u: any) => ({
          id: u.id,
          sku: u.sku,
          orderId: u.marketplace_order_id,
          reasons: u.reasons || [],
          score: u.score,
        })),
      };
    },
    decideSaleMatch: async (id: string, action: "confirm" | "reject") => {
      const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
      return decideSaleMatch(db, tenantId, id, action);
    },
    readBuyList: () => readBuyList(userId),
    setItemCost: (sku: string, cost: number) => updateStockItem(tenantId, sku, { cost }),
    getStockSyncStatus: async () => {
      const syncService = new InventorySyncService();
      const [lastSync, syncHistory, marketplaceInventoryCounts] = await Promise.all([
        syncService.getLastSyncStatus(tenantId),
        syncService.getSyncHistory(tenantId, 10),
        syncService.getInventoryCountsByMarketplace(tenantId),
      ]);
      let schedule: any = null;
      try {
        schedule = await getScheduleStatus(tenantId, {
          trialStatusFor: (id: string) => getTrialStatus({ tenantId: id, userId }),
        });
      } catch {
        schedule = {
          state: "schedule_unavailable",
          enabled: false,
          intervalMinutes: null,
          autoSync: false,
          trial: { metered: false, exhausted: false },
          nextRunAt: null,
          sites: [],
          notSupported: [],
          checkedAt: new Date().toISOString(),
        };
      }
      const localReport = readLastSyncReport();
      return { lastSync, syncHistory, marketplaceInventoryCounts, schedule, localReport };
    },
    runEbayStockSync: async ({ dryRun = false, trigger = "manual" } = {}) => {
      const session = { tenantId, userId };
      if (!dryRun) await assertTrialAvailable(session, "sync");
      const run = await runEbayInventorySync({ tenantId, userId, trigger, dryRun });
      if (!dryRun) await recordTrialAction(session, "sync", "ebay");
      return run;
    },
    runShopifyStockSync: async ({ trigger = "manual" } = {}) => {
      const session = { tenantId, userId };
      await assertTrialAvailable(session, "sync");
      const run = await runShopifyInventorySync({ tenantId, userId, trigger });
      if (!run?.empty) await recordTrialAction(session, "sync", "shopify");
      return run;
    },
    runWhatnotStockSync: async ({ trigger = "manual" } = {}) =>
      runWhatnotInventorySync({ tenantId, userId, trigger }),
    previewOutboundStockSync: async (site: "facebook" | "instagram" | "shopify", product: any) => {
      if (site === "facebook") return syncToFacebook(product, { dryRun: true }, tenantId);
      if (site === "instagram") return syncToInstagram(product, { dryRun: true }, tenantId);
      return new ShopifyConnector().createListing({ ...product, tenantId }, { dryRun: true });
    },
    listStockAlerts: async () => {
      const filter = `tenant_id=eq.${encodeURIComponent(tenantId)}`;
      const rows = await supabaseRest(
        process.env,
        "GET",
        `/stock_alerts?${filter}&select=id,product_id,sku,product_title,quantity,threshold,status,prev_status,is_read,created_at,updated_at,restocked_at&order=created_at.desc&limit=100`,
        null,
        null,
        { timeoutMs: 8000 },
      );
      const alerts = Array.isArray(rows) ? rows : [];
      return {
        alerts,
        unreadCount: alerts.filter((row: any) => row.status !== "archived" && !row.is_read).length,
      };
    },
    updateStockAlert: async ({ action, id }: { action: string; id?: string }) => {
      const filter = `tenant_id=eq.${encodeURIComponent(tenantId)}`;
      const call = (method: string, path: string, body: any = null) =>
        supabaseRest(process.env, method, path, body, null, { timeoutMs: 8000 });
      if (action === "mark_all_read") {
        await call("PATCH", `/stock_alerts?${filter}&status=neq.archived&is_read=eq.false`, { is_read: true });
        return { updated: true };
      }
      if (action === "clear_read") {
        const readRows = await call(
          "GET",
          `/stock_alerts?${filter}&status=neq.archived&is_read=eq.true&select=id,status&limit=100`,
        );
        for (const row of readRows || []) {
          await call("PATCH", `/stock_alerts?id=eq.${encodeURIComponent(row.id)}&${filter}`, {
            status: "archived",
            prev_status: row.status,
          });
        }
        return { archived: (readRows || []).length };
      }
      if (!id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
        throw new Error("Choose a valid alert ID.");
      }
      const current = await call(
        "GET",
        `/stock_alerts?id=eq.${encodeURIComponent(id)}&${filter}&select=id,status,prev_status&limit=1`,
      );
      if (!Array.isArray(current) || !current.length) throw new Error("Alert not found.");
      let changes: Record<string, any>;
      if (action === "mark_read") changes = { is_read: true };
      else if (action === "mark_unread") changes = { is_read: false };
      else if (action === "archive") {
        if (current[0].status === "archived") return { ok: true };
        changes = { status: "archived", prev_status: current[0].status };
      } else if (action === "restore") {
        if (current[0].status !== "archived") throw new Error("Only archived alerts can be restored.");
        changes = { status: current[0].prev_status || "open", prev_status: null };
      } else {
        throw new Error("Unknown alert action.");
      }
      await call("PATCH", `/stock_alerts?id=eq.${encodeURIComponent(id)}&${filter}`, changes);
      return { id, ...changes };
    },
    getStockAlertSettings: async () => {
      const filter = `tenant_id=eq.${encodeURIComponent(tenantId)}`;
      const rows = await supabaseRest(
        process.env,
        "GET",
        `/stock_alert_settings?${filter}&select=threshold,email_enabled&limit=1`,
        null,
        null,
        { timeoutMs: 8000 },
      );
      const list = Array.isArray(rows) ? rows : [];
      return {
        settings: list[0] || { threshold: DEFAULT_STOCK_ALERT_THRESHOLD, email_enabled: false },
        emailAvailable: Boolean(process.env.RESEND_API_KEY && process.env.STOCK_ALERT_FROM_EMAIL),
      };
    },
    updateStockAlertSettings: async ({ threshold, email_enabled }: { threshold: number; email_enabled: boolean }) => {
      const emailAvailable = Boolean(process.env.RESEND_API_KEY && process.env.STOCK_ALERT_FROM_EMAIL);
      if (email_enabled && !emailAvailable) {
        throw new Error("Email alerts require RESEND_API_KEY and STOCK_ALERT_FROM_EMAIL on the server.");
      }
      const filter = `tenant_id=eq.${encodeURIComponent(tenantId)}`;
      const existing = await supabaseRest(
        process.env,
        "GET",
        `/stock_alert_settings?${filter}&select=tenant_id&limit=1`,
        null,
        null,
        { timeoutMs: 8000 },
      );
      const values = { threshold, email_enabled };
      if (Array.isArray(existing) && existing.length) {
        await supabaseRest(process.env, "PATCH", `/stock_alert_settings?${filter}`, values, null, { timeoutMs: 8000 });
      } else {
        await supabaseRest(
          process.env,
          "POST",
          "/stock_alert_settings",
          { tenant_id: tenantId, ...values },
          { Prefer: "return=minimal" },
          { timeoutMs: 8000 },
        );
      }
      await supabaseRest(
        process.env,
        "POST",
        "/rpc/refresh_stock_alerts_for_tenant",
        { p_tenant_id: tenantId },
        null,
        { timeoutMs: 8000 },
      );
      return { settings: values, emailAvailable };
    },
    getRepricingSnapshot: isOwner
      ? async () => pricingService(tenantId).snapshot()
      : undefined,
    configureRepricingMargin: isOwner
      ? async (marginPct: number) => pricingService(tenantId).configure(marginPct)
      : undefined,
    declineRepricingSuggestion: isOwner
      ? async (id: string) => pricingService(tenantId).decide(id, "decline")
      : undefined,
    getShippingPlanSnapshot: isOwner
      ? async () => {
          const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
          const today = localDateKey(new Date(), process.env.MORNING_RUN_TIMEZONE || "America/New_York");
          const [snap, settingsRes, spentRes] = await Promise.all([
            shippingSaver.snapshot(db, tenantId, today),
            db.from("shipping_settings").select("daily_label_cap").eq("tenant_id", tenantId).maybeSingle(),
            db.from("label_purchases").select("amount").eq("tenant_id", tenantId).eq("run_date", today),
          ]);
          const cap = Number(settingsRes?.data?.daily_label_cap);
          const dailyLabelCap = Number.isFinite(cap) && cap > 0 ? cap : null;
          const spentToday = (spentRes?.data || []).reduce((sum: number, row: any) => sum + Number(row.amount || 0), 0);
          return { snapshot: snap, dailyLabelCap, spentToday };
        }
      : undefined,
    declineShippingPlan: isOwner
      ? async (planId: string) => {
          const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
          const today = localDateKey(new Date(), process.env.MORNING_RUN_TIMEZONE || "America/New_York");
          return shippingSaver.decide(db, tenantId, today, planId, false);
        }
      : undefined,
    removePhotoBackground: isOwner
      ? async ({ photoUrl, backgroundId, edit }: { photoUrl: string; backgroundId?: string; edit?: { brightness?: number; contrast?: number; rotate?: number; cropAspect?: string } }) => {
          // The page route /api/omni-lister/remove-bg pays for housekeeping under a
          // customer budget (10/hour). Buddy consumes the SAME budget so one budget
          // covers both doors, with the same fail-closed production posture and the
          // same local-dev tenant fallback as the page.
          const { consumeCustomerLimit } = require("../customerRateLimit");
          const { checkTenantRateLimit } = require("../rateLimit");
          const decideLocal = () => checkTenantRateLimit(tenantId, "remove-bg", { max: 10 });
          let allowed = true;
          try {
            const rl = await consumeCustomerLimit({ tenantId }, "remove-bg", { max: 10 });
            if (rl.localFallback) allowed = decideLocal().allowed;
            else if (!rl.configured) return { limited: true, configured: false, error: "Customer rate limiting is not configured on this server." };
            else allowed = rl.allowed;
          } catch {
            allowed = process.env.NODE_ENV === "production" ? false : decideLocal().allowed;
          }
          if (!allowed) return { limited: true, error: "Customer usage limit reached. Please try again later." };
          const url = new URL(photoUrl);
          if (!["http:", "https:"].includes(url.protocol)) throw new Error("Only http(s) product photo URLs can be cut out.");
          const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
          if (!res.ok) throw new Error(`Product photo download failed (${res.status}).`);
          const buffer = Buffer.from(await res.arrayBuffer());
          if (!buffer.length || buffer.length > 12 * 1024 * 1024) throw new Error("Product photo is empty or over 12 MB.");
          const output = await removePhotoBackgroundLocal(buffer);
          let backgroundDataUrl: string | null = null;
          let appliedBackgroundId = "original";
          if (backgroundId && backgroundId !== "original") {
            if (!isPhotoBackgroundId(backgroundId)) throw new Error(`Unknown background "${backgroundId}".`);
            const applied = await applyPhotoBackground(output.transparent, backgroundId);
            backgroundDataUrl = `data:image/png;base64,${applied.buffer.toString("base64")}`;
            appliedBackgroundId = applied.backgroundId;
          }
          let editedDataUrl: string | null = null;
          let appliedEdit: any = null;
          if (edit) {
            const normalized = normalizePhotoEdit(edit);
            if (!isIdentityEdit(normalized)) {
              const finalBuffer = backgroundDataUrl
                ? Buffer.from(backgroundDataUrl.split(",")[1], "base64")
                : output.transparent;
              const edited = await applyPhotoEdit(finalBuffer, normalized);
              editedDataUrl = `data:image/png;base64,${edited.buffer.toString("base64")}`;
              appliedEdit = normalized;
            }
          }
          return {
            provider: output.provider,
            model: output.model || null,
            coveragePct: output.coveragePct,
            backgroundId: appliedBackgroundId,
            backgroundDataUrl,
            editedDataUrl,
            edit: appliedEdit,
            cutoutDataUrl: `data:image/png;base64,${output.transparent.toString("base64")}`,
          };
        }
      : undefined,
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
