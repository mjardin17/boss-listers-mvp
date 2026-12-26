"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { authedFetch, getValidSession } from "../../lib/clientAuth";

type Draft = {
  id: string;
  tenantId: string;
  ownerUserId: string;
  channel: { id: string; name: string; niche: string; group: string; status: string; connected?: boolean; uploadsLeft?: number } | null;
  format: string;
  formatLabel: string;
  status: string;
  kind?: string;
  stockCommercial?: {
    mode?: string;
    backgroundId?: string;
    backgroundLabel?: string;
    previewFrame?: string | null;
    totalSeconds?: number;
  } | null;
  lotCommercial?: {
    title?: string;
    price?: number;
    main_photo?: string | null;
    items?: Array<{ title: string; photo: string }>;
    totalSeconds?: number;
  } | null;
  title: string;
  titleLength: number;
  titleMax: number;
  description: string;
  pinnedComment?: string | null;
  trackedLink?: {
    code: string;
    ref: string;
    shortUrl: string;
    targetUrl: string;
    trackedUrl: string;
    utm?: { source: string; medium: string; campaign: string };
  } | null;
  tags: string[];
  thumbnailFrame: string | null;
  videoFilePath: string | null;
  items: Array<{
    id: string;
    sku?: string | null;
    title: string;
    set?: string | null;
    cardNumber?: string | null;
    condition?: string | null;
    priceMedian?: number | null;
    ebayListingId?: string | null;
    ebayOfferId?: string | null;
    listedOnEbay?: boolean;
    storeUrl?: string | null;
  }>;
  ebayListing?: {
    listingId?: string | null;
    sku?: string | null;
    offerId?: string | null;
    title?: string | null;
    listedOnEbay?: boolean;
  } | null;
  ebayListingVideo?: {
    status?: string | null;
    videoId?: string | null;
    idempotencyKey?: string | null;
    listingId?: string | null;
    sku?: string | null;
    ebayVideoStatus?: string | null;
    ebayStatusMessage?: string | null;
    errorMessage?: string | null;
    verified?: boolean;
    attachedAt?: string | null;
    steps?: Array<{ key: string; label: string; state: string }>;
  } | null;
  voiceoverEnabled?: boolean;
  captionsEnabled?: boolean;
  voice?: string | null;
  voiceover?: { voiceLabel?: string; durationSeconds?: number; engine?: string } | null;
  captions?: { cueCount?: number; style?: { size?: string; color?: string; position?: string } } | null;
  youtubeChannel?: {
    channelId: string;
    channelTitle: string;
    channelThumbnailUrl?: string | null;
    channelSubscriberCount?: string | null;
    status?: string | null;
  } | null;
  youtubeChannelId?: string | null;
  youtubeChannelTitle?: string | null;
  youtubeChannelSource?: string | null;
  scheduledFor?: string | null;
  calendarReason?: string | null;
  createdAt: string;
  updatedAt: string;
  shelflineDraftId: string | null;
  shelflineStatus: string | null;
  shelflineError: string | null;
  siteVariants?: Array<{
    id: string;
    site: "youtube" | "tiktok" | "instagram";
    siteLabel: string;
    status: string;
    approved: boolean;
    title?: string;
    description?: string;
    caption?: string;
    trackedLink?: string | null;
    tags?: string[];
    hashtags?: string[];
    promotionalContent?: { label: string; discloseContent: boolean; yourBrand: boolean };
    connected: boolean;
    connectionLabel: string;
    signinHubUrl: string | null;
  }>;
};

type RoutingSiteCap = {
  site: string;
  label: string;
  mode: "publish-ready" | "package-only" | "not-available";
  how: string;
  needs: string | null;
};

type RoutingRule = {
  category: string;
  channelId: string | null;
  channelGroup: string | null;
  sites: RoutingSiteCap[];
  channel: { id: string; name: string } | null;
};

type RoutingByCategory = { diecast: RoutingRule; cards: RoutingRule; "store/social": RoutingRule };

/** Draft category for the routing table: cards, diecast, or the store/social lane. */
function categoryForDraft(draft: Draft): keyof RoutingByCategory {
  const niche = String(draft.channel?.niche || "").toLowerCase();
  if (niche.includes("card")) return "cards";
  if (niche.includes("diecast")) return "diecast";
  return "store/social";
}

/** Returns the single eBay listing for an approved draft, or null when not eligible. */
function ebayListingForApprovedDraft(draft: Draft) {
  if (!["ready_for_review", "approved", "published"].includes(draft.status)) return null;
  if (draft.stockCommercial?.mode === "roundup") return null;
  if (!Array.isArray(draft.items) || draft.items.length !== 1) return null;
  const explicit = draft.ebayListing || null;
  const item = draft.items[0];
  const urlMatch = /ebay\.com\/itm\/(?:[^/?#]+\/)?(\d{8,16})(?:[/?#]|$)/i.exec(String(item?.storeUrl || ""));
  const listingId = explicit?.listingId || item?.ebayListingId || (urlMatch ? urlMatch[1] : null) || null;
  const offerId = explicit?.offerId || item?.ebayOfferId || null;
  const listedOnEbay = Boolean(explicit?.listedOnEbay || listingId || offerId || item?.listedOnEbay);
  if (!listedOnEbay) return null;
  const sku = explicit?.sku || item?.sku || item?.id || null;
  if (!listingId && !offerId && !sku) return null;
  return {
    listingId,
    offerId,
    sku,
    title: explicit?.title || item?.title || draft.title,
    listedOnEbay: true,
  };
}

type EbayPanelState = {
  draftId: string;
  loading: boolean;
  preview: any | null;
  previewError: string;
  approvedYes: boolean;
  sending: boolean;
  polling: boolean;
  job: any | null;
  error: string;
  notice: string;
};

export default function VideoDraftsPage() {
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [channels, setChannels] = useState<Array<{ id: string; name: string; connected: boolean; uploadsLeft: number }>>([]);
  const [shelfline, setShelfline] = useState<{ ok: boolean; configured: boolean; hasUrl: boolean; hasKey: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [youtubeOptions, setYoutubeOptions] = useState<Array<{ channelId: string; channelTitle: string; channelSubscriberCount: string | null; status: string }>>([]);
  const [youtubeOptionsState, setYoutubeOptionsState] = useState<"loading" | "ready" | "error">("loading");
  const [savingChannel, setSavingChannel] = useState<Record<string, boolean>>({});
  const [routing, setRouting] = useState<RoutingByCategory | null>(null);
  const [destPanelFor, setDestPanelFor] = useState<string | null>(null);
  const [channelOverride, setChannelOverride] = useState<Record<string, string>>({});
  const [ebayPanel, setEbayPanel] = useState<EbayPanelState | null>(null);

  const request = useCallback(async (url: string, init: RequestInit = {}) => {
    const session = await getValidSession("/video-drafts");
    if (!session?.accessToken) throw new Error("Sign in to use video drafts.");
    const response = await authedFetch(url, init, "/video-drafts");
    const data = await response.json();
    if (!response.ok || data.ok === false) throw new Error(data.error || `Request failed (${response.status}).`);
    return data;
  }, []);

  const load = useCallback(async () => {
    try {
      const [draftsData, channelsData, settingsData] = await Promise.all([
        request("/api/video-drafts"),
        fetch("/api/shelfline/channels").then((r) => r.json()),
        fetch("/api/shelfline/settings").then((r) => r.json()),
      ]);
      setDrafts(draftsData.drafts || []);
      if (channelsData.ok) setChannels(channelsData.channels || []);
      if (settingsData.ok) setShelfline(settingsData);
      try {
        const ytData = await request("/api/video-drafts/youtube-channels");
        setYoutubeOptions(ytData.channels || []);
        setYoutubeOptionsState("ready");
      } catch {
        setYoutubeOptions([]);
        setYoutubeOptionsState("error"); // drafts still work; the dropdown says so
      }
      try {
        const routingData = await fetch("/api/creator-routing").then((r) => r.json());
        if (routingData.ok) setRouting(routingData.routing?.byCategory || null);
      } catch {
        setRouting(null); // routing is owner-only; the page works without it
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load video drafts.");
    }
  }, [request]);

  useEffect(() => {
    void load();
  }, [load]);

  async function saveYouTubeChannel(draft: Draft, channelId: string) {
    if (!channelId || savingChannel[draft.id]) return;
    setSavingChannel((m) => ({ ...m, [draft.id]: true }));
    setError(""); setMessage("");
    try {
      const data = await request(`/api/video-drafts/${draft.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "set_youtube_channel", channelId }),
      });
      setDrafts((prev) => prev.map((d) => (d.id === draft.id ? { ...d, ...data.draft } : d)));
      setMessage(data.message || "YouTube channel saved. Nothing posts until you approve this draft.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save the YouTube channel.");
    } finally {
      setSavingChannel((m) => ({ ...m, [draft.id]: false }));
    }
  }

  async function approveDraft(draft: Draft) {
    setBusy(true); setError(""); setMessage("");
    try {
      await request(`/api/video-drafts/${draft.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "approve" }),
      });
      void load();
      setMessage("Draft marked ready for review.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not approve draft.");
    } finally { setBusy(false); }
  }

  async function sendToShelfline(draft: Draft, channelName: string) {
    setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch("/api/shelfline/drafts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: draft.id,
          channelId: draft.channel?.id,
          channel: draft.channel,
          title: draft.title,
          description: draft.description,
          tags: draft.tags,
          thumbnailFrame: draft.thumbnailFrame,
          videoFilePath: draft.videoFilePath,
          items: draft.items,
          scripts: [],
        }),
      });
      const data = await response.json();
      if (data.offline) {
        setError(`Shelfline is not configured or unreachable: ${data.reason}. Draft is saved locally and will send when Shelfline is available.`);
        return;
      }
      if (!data.ok) throw new Error(data.error || "Could not send draft to Shelfline.");
      await request(`/api/video-drafts/${draft.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "mark_shelfline_sent", shelflineDraftId: data.draftId }),
      });
      void load();
      setMessage(`Draft sent to Shelfline for ${channelName} review.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not send draft to Shelfline.");
    } finally { setBusy(false); }
  }

  async function generateVariants(draft: Draft) {
    setBusy(true); setError(""); setMessage("");
    try {
      const data = await request(`/api/video-drafts/${draft.id}/variants`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "generate" }),
      });
      await load();
      setMessage(data.message || "Site variants created as drafts.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not make site variants.");
    } finally { setBusy(false); }
  }

  async function approveVariant(draft: Draft, site: "youtube" | "tiktok" | "instagram") {
    setBusy(true); setError(""); setMessage("");
    try {
      const data = await request(`/api/video-drafts/${draft.id}/variants`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "approve_variant", site }),
      });
      await load();
      setMessage(data.message || "Variant approved.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not approve variant.");
    } finally { setBusy(false); }
  }

  async function openEbayVideoPanel(draft: Draft) {
    if (ebayPanel?.draftId === draft.id) {
      setEbayPanel(null);
      return;
    }
    const existingJob = draft.ebayListingVideo || null;
    setEbayPanel({
      draftId: draft.id,
      loading: true,
      preview: null,
      previewError: "",
      approvedYes: false,
      sending: false,
      polling: false,
      job: existingJob,
      error: "",
      notice: "",
    });
    try {
      const session = await getValidSession("/video-drafts");
      if (!session?.accessToken) throw new Error("Sign in to check eBay video rules.");
      const response = await authedFetch(
        "/api/channels/ebay/listing-video",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "draft_preview", draftId: draft.id }),
        },
        "/video-drafts",
      );
      const data = await response.json();
      setEbayPanel((cur) => {
        if (!cur || cur.draftId !== draft.id) return cur;
        if (!response.ok || data.ok === false) {
          return {
            ...cur,
            loading: false,
            preview: null,
            previewError: data.error || "This video failed eBay video rules.",
          };
        }
        return {
          ...cur,
          loading: false,
          preview: data,
          previewError: "",
        };
      });
    } catch (e) {
      setEbayPanel((cur) =>
        cur && cur.draftId === draft.id
          ? { ...cur, loading: false, previewError: e instanceof Error ? e.message : "Could not check eBay video rules." }
          : cur,
      );
    }
  }

  const pollDraftEbayVideo = useCallback(async (draftId: string, idempotencyKey?: string | null) => {
    setEbayPanel((cur) => (cur && cur.draftId === draftId ? { ...cur, polling: true, error: "" } : cur));
    try {
      const response = await authedFetch(
        "/api/channels/ebay/listing-video",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "draft_poll",
            draftId,
            ...(idempotencyKey ? { idempotencyKey } : {}),
          }),
        },
        "/video-drafts",
      );
      const data = await response.json();
      setEbayPanel((cur) => {
        if (!cur || cur.draftId !== draftId) return cur;
        return {
          ...cur,
          polling: false,
          job: data.job || cur.job,
          error: data.ok === false ? data.error || "eBay could not finish processing this video." : "",
          notice:
            data.ok && data.status === "live"
              ? "Video is live on your eBay listing. Nothing else on the listing changed."
              : data.message || cur.notice,
        };
      });
      if (data.ok && data.status === "live") void load();
    } catch {
      setEbayPanel((cur) =>
        cur && cur.draftId === draftId ? { ...cur, polling: false, error: "Could not check eBay processing status right now." } : cur,
      );
    }
  }, [load]);

  useEffect(() => {
    if (!ebayPanel || ebayPanel.job?.status !== "checking") return undefined;
    const timer = setTimeout(() => {
      void pollDraftEbayVideo(ebayPanel.draftId, ebayPanel.job?.idempotencyKey || null);
    }, 6000);
    return () => clearTimeout(timer);
  }, [ebayPanel, pollDraftEbayVideo]);

  async function confirmPutOnEbay(draft: Draft) {
    if (!ebayPanel || ebayPanel.draftId !== draft.id || !ebayPanel.preview?.ok || !ebayPanel.approvedYes || ebayPanel.sending) return;
    setEbayPanel((cur) => (cur ? { ...cur, sending: true, error: "", notice: "" } : cur));
    try {
      const response = await authedFetch(
        "/api/channels/ebay/listing-video",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "draft_send",
            draftId: draft.id,
            approval: {
              ...ebayPanel.preview.approvalBinding,
              approved: true,
              confirm: ebayPanel.preview.confirmPhrase,
              approvedAt: new Date().toISOString(),
            },
          }),
        },
        "/video-drafts",
      );
      const data = await response.json();
      setEbayPanel((cur) => {
        if (!cur || cur.draftId !== draft.id) return cur;
        return {
          ...cur,
          sending: false,
          job: data.job || cur.job,
          error: !response.ok || data.ok === false ? data.error || "eBay could not attach this video." : "",
          notice:
            data.ok && data.status === "live"
              ? "Video is live on your eBay listing. Nothing else on the listing changed."
              : data.ok
                ? data.message || "Uploaded to eBay. Waiting for eBay to finish checking it before attaching."
                : "",
        };
      });
      void load();
    } catch {
      setEbayPanel((cur) =>
        cur && cur.draftId === draft.id
          ? { ...cur, sending: false, error: "Connection dropped while sending. Check status before trying again." }
          : cur,
      );
    }
  }

  const shelflineStatus = shelfline === null ? "Checking Shelfline…" : shelfline.configured ? "Shelfline connected" : "Shelfline not configured";
  const shelflineStatusClass = shelfline === null ? "border-zinc-600 bg-zinc-900/50 text-zinc-400" : shelfline.configured ? "border-emerald-400/40 bg-emerald-400/10 text-emerald-200" : "border-rose-500/40 bg-rose-500/10 text-rose-200";

  const statusStyle = (status: string) => {
    switch (status) {
      case "drafting": return "bg-zinc-900 border-zinc-700 text-zinc-400";
      case "ready_for_review": return "bg-amber-900/30 border-amber-500/50 text-amber-300";
      case "approved": return "bg-emerald-900/30 border-emerald-500/50 text-emerald-300";
      case "published": return "bg-emerald-900 border-emerald-500 text-emerald-200";
      case "failed": return "bg-rose-900/30 border-rose-500/50 text-rose-300";
      default: return "bg-zinc-900 border-zinc-700 text-zinc-400";
    }
  };

  const channelForDraft = (draft: Draft) => {
    if (draft.channel) return draft.channel;
    return channels.find((c) => c.name === draft.channel?.name) || null;
  };

  /** Routing rule for this draft's category (owner only; null otherwise). */
  const ruleForDraft = (draft: Draft): RoutingRule | null => {
    if (!routing) return null;
    try {
      return routing[categoryForDraft(draft)] || null;
    } catch {
      return null;
    }
  };

  /** Channel actually used when sending: Joshua's per-draft override wins, then the routing default. */
  const effectiveChannel = (draft: Draft) => {
    const rule = ruleForDraft(draft);
    const overrideId = channelOverride[draft.id];
    if (overrideId) {
      const c = channels.find((x) => x.id === overrideId);
      if (c) return c;
    }
    if (rule?.channel?.id) {
      const ruleChannel = rule.channel;
      const c = channels.find((x) => x.id === ruleChannel.id);
      if (c) return c;
    }
    if (rule?.channelGroup) {
      const c = channels.find((x) => (x as any).group === rule.channelGroup || x.name === rule.channelGroup);
      if (c) return c;
    }
    return channelForDraft(draft);
  };

  const modeChip = (mode: string) =>
    mode === "publish-ready"
      ? "rounded-full border border-emerald-500/50 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-bold text-emerald-300"
      : mode === "package-only"
        ? "rounded-full border border-amber-500/50 bg-amber-500/10 px-2 py-0.5 text-[10px] font-bold text-amber-300"
        : "rounded-full border border-zinc-600 bg-zinc-900 px-2 py-0.5 text-[10px] font-bold text-zinc-400";

  return (
    <main className="min-h-screen bg-zinc-950 px-4 py-8 text-zinc-100 sm:px-8">
      <div className="mx-auto max-w-4xl space-y-6">
        <header className="rounded-3xl border border-zinc-800 bg-zinc-900 p-6 sm:p-8">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <p className="text-xs font-bold uppercase tracking-[0.22em] text-emerald-300">BossListers · Channel Videos</p>
              <h1 className="mt-2 text-3xl font-black sm:text-4xl">Video Drafts</h1>
              <p className="mt-3 max-w-3xl text-sm leading-6 text-zinc-300">Drafts go to Shelfline for Joshua's review. Nothing uploads to YouTube from BossListers. Publishing happens only in Shelfline after you tap approve there.</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Link href="/video-calendar" className="rounded-full border border-zinc-600 bg-zinc-950 px-3.5 py-1.5 text-xs font-bold text-zinc-200 hover:bg-zinc-800">
                Weekly Calendar
              </Link>
              <Link href="/video-scoreboard" className="rounded-full border border-emerald-400/50 bg-emerald-400/10 px-3.5 py-1.5 text-xs font-bold text-emerald-200 hover:bg-emerald-400/20">
                What sold from video
              </Link>
              <span className={`rounded-full border px-3 py-1.5 text-xs font-semibold ${shelflineStatusClass}`}>{shelflineStatus}</span>
            </div>
          </div>
        </header>

        {error && <div role="alert" className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-4 text-sm text-rose-100">{error}</div>}
        {message && <div role="status" className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-4 text-sm text-emerald-100">{message}</div>}

        {!shelfline?.configured && (
          <section className="rounded-xl border border-zinc-700 bg-zinc-950/80 p-4">
            <h3 className="text-xs font-bold text-zinc-400 uppercase mb-3">Shelfline setup</h3>
            <p className="text-sm text-zinc-400 mb-3">Set Shelfline URL and API key in settings. Neither value is shown after saving. Channels and draft status come from Shelfline (Joshua connects each YouTube channel there once).</p>
            <button disabled={true} className="rounded-xl border border-zinc-600 px-4 py-2.5 text-sm font-bold hover:bg-zinc-800">Configure Shelfline (settings page coming)</button>
          </section>
        )}

        <section className="rounded-3xl border border-zinc-800 bg-zinc-900 p-5 sm:p-6">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="text-xl font-bold">Drafts queue</h2>
              <p className="mt-1 text-sm text-zinc-400">{drafts.length} draft{drafts.length === 1 ? "" : "s"} · status polled from Shelfline every 30s</p>
            </div>
          </div>
          {drafts.length === 0 ? (
            <p className="mt-6 text-sm text-zinc-500">No video drafts yet. Create one from the stock page, Card Brain batch results, or grouped drafts.</p>
          ) : (
            <div className="mt-5 space-y-3">
              {drafts.map((draft) => {
                const ch = effectiveChannel(draft);
                const rule = ruleForDraft(draft);
                const tagText = draft.tags.slice(0, 4).join(" ");
                const ebayListing = ebayListingForApprovedDraft(draft);
                const activeEbayPanel = ebayPanel && ebayPanel.draftId === draft.id ? ebayPanel : null;
                const savedEbayStatus = draft.ebayListingVideo?.status || null;
                return (
                  <article key={draft.id} className="rounded-xl border border-zinc-700 bg-zinc-950 p-4">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <p className="font-semibold">{draft.title}</p>
                        <p className="text-xs text-zinc-400">
                          {draft.items.length} item{draft.items.length === 1 ? "" : "s"} · {draft.formatLabel} ·{" "}
                          <span className="font-semibold text-zinc-200">Shelfline review: {ch?.name || "not set"}</span> ·{" "}
                          {ch?.connected || (ch as any)?.status === "connected" ? "connected" : "not connected"}
                          {rule?.channelGroup ? ` · group: ${rule.channelGroup}` : ""}
                        </p>
                        {draft.scheduledFor && (
                          <p className="mt-1 text-xs font-semibold text-amber-300">
                            Scheduled slot: {draft.scheduledFor}{draft.calendarReason ? ` · ${draft.calendarReason}` : ""}
                          </p>
                        )}
                        <p className="text-xs text-zinc-500">{tagText}</p>
                        <div className="mt-3 rounded-xl border border-zinc-700 bg-zinc-900/40 p-3">
                          <label htmlFor={`yt-channel-${draft.id}`} className="block text-[11px] font-bold uppercase tracking-wide text-zinc-300">
                            YouTube channel for this video
                          </label>
                          {youtubeOptionsState === "loading" ? (
                            <p className="mt-1.5 text-sm text-zinc-400">Loading your channels…</p>
                          ) : youtubeOptions.length === 0 ? (
                            <p className="mt-1.5 text-sm leading-5 text-zinc-400">
                              No YouTube channel is connected yet.{" "}
                              <Link href="/connected-accounts" className="font-semibold text-emerald-300 underline">
                                Connect one in Connected accounts
                              </Link>
                              .{youtubeOptionsState === "error" ? " We could not load your channels just now — try again in a moment." : ""}
                            </p>
                          ) : (
                            <>
                              <select
                                id={`yt-channel-${draft.id}`}
                                aria-label="YouTube channel for this video"
                                disabled={Boolean(savingChannel[draft.id])}
                                value={draft.youtubeChannelId || ""}
                                onChange={(e) => void saveYouTubeChannel(draft, e.target.value)}
                                className="mt-1.5 w-full max-w-md rounded-lg border border-zinc-600 bg-zinc-950 px-3 py-2.5 text-base text-zinc-100 disabled:opacity-50 sm:text-sm"
                              >
                                <option value="" disabled>
                                  Pick a channel…
                                </option>
                                {youtubeOptions.map((c) => (
                                  <option key={c.channelId} value={c.channelId}>
                                    {c.channelTitle}
                                  </option>
                                ))}
                              </select>
                              <p className="mt-1.5 text-[11px] leading-4 text-zinc-500">
                                {savingChannel[draft.id]
                                  ? "Saving…"
                                  : draft.youtubeChannelSource === "category-default"
                                    ? "Picked from the item category. Change it any time — nothing posts until you approve."
                                    : draft.youtubeChannelSource === "manual"
                                      ? "Your pick. Change it any time — nothing posts until you approve."
                                      : "Not picked yet. Pick the channel this video goes to — nothing posts until you approve."}
                              </p>
                            </>
                          )}
                        </div>
                        {draft.trackedLink?.shortUrl && (
                          <p className="mt-1.5 text-xs text-emerald-300">
                            Tracked link:{" "}
                            <a href={draft.trackedLink.shortUrl} target="_blank" rel="noreferrer" className="underline">
                              {draft.trackedLink.shortUrl}
                            </a>
                          </p>
                        )}
                        {draft.pinnedComment && (
                          <p className="mt-1 text-xs text-zinc-400">Pinned comment: {draft.pinnedComment}</p>
                        )}
                        {(draft.voiceoverEnabled !== undefined || draft.captionsEnabled !== undefined) && (
                          <p className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px]">
                            <span className={`rounded-full border px-2 py-0.5 font-semibold ${draft.voiceoverEnabled !== false ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200" : "border-zinc-700 bg-zinc-900 text-zinc-400"}`}>
                              Voiceover: {draft.voiceoverEnabled !== false ? (draft.voiceover?.voiceLabel || draft.voice || "on") : "off"}
                              {draft.voiceover?.durationSeconds ? ` (${draft.voiceover.durationSeconds}s)` : ""}
                            </span>
                            <span className={`rounded-full border px-2 py-0.5 font-semibold ${draft.captionsEnabled !== false ? "border-sky-500/40 bg-sky-500/10 text-sky-200" : "border-zinc-700 bg-zinc-900 text-zinc-400"}`}>
                              Captions: {draft.captionsEnabled !== false ? `${draft.captions?.cueCount ? `${draft.captions.cueCount} lines` : "on"}` : "off"}
                            </span>
                          </p>
                        )}
                        {draft.kind === "lot-commercial" && draft.lotCommercial && (
                          <p className="mt-1.5 flex flex-wrap items-center gap-2 text-xs">
                            <span className="rounded-full bg-sky-400/15 border border-sky-400/40 px-2 py-0.5 font-bold text-sky-200">
                              Lot commercial{draft.lotCommercial.totalSeconds ? ` · ${draft.lotCommercial.totalSeconds}s` : ""}{draft.lotCommercial.items?.length ? ` · ${draft.lotCommercial.items.length} items` : ""}{draft.lotCommercial.price != null ? ` · $${Number(draft.lotCommercial.price).toFixed(2)} for the lot` : ""}
                            </span>
                            {draft.lotCommercial.main_photo && (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img src={draft.lotCommercial.main_photo} alt="Group photo" className="h-14 w-14 rounded border border-zinc-700 object-cover" />
                            )}
                          </p>
                        )}
                        {draft.kind === "stock-commercial" && draft.stockCommercial && (
                          <p className="mt-1.5 flex flex-wrap items-center gap-2 text-xs">
                            <span className="rounded-full bg-amber-400/15 border border-amber-400/40 px-2 py-0.5 font-bold text-amber-200">
                              Stock commercial{draft.stockCommercial.backgroundLabel ? ` · ${draft.stockCommercial.backgroundLabel}` : ""}
                              {draft.stockCommercial.mode === "roundup" ? ` · roundup (${draft.items.length} items)` : ""}
                              {draft.stockCommercial.totalSeconds ? ` · ${draft.stockCommercial.totalSeconds}s` : ""}
                            </span>
                            {draft.stockCommercial.previewFrame && (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img src={draft.stockCommercial.previewFrame} alt="" className="h-14 w-9 rounded border border-zinc-700 object-cover" />
                            )}
                          </p>
                        )}
                      </div>
                      <span className={`rounded border px-2 py-0.5 text-[10px] font-bold ${statusStyle(draft.status)}`}>{draft.status.replaceAll("_", " ")}</span>
                    </div>
                    {draft.shelflineError && <p className="mt-2 text-xs text-rose-400">{draft.shelflineError}</p>}
                    <div className="mt-3 flex flex-wrap gap-2">
                      {draft.status === "drafting" && (
                        <button disabled={busy} onClick={() => void approveDraft(draft)} className="rounded-lg bg-emerald-400 px-3 py-2 text-xs font-bold text-zinc-950 disabled:opacity-40">Approve to Shelfline</button>
                      )}
                      {draft.status === "ready_for_review" && (
                        <button disabled={busy} onClick={() => void sendToShelfline(draft, ch?.name || "a channel")} className="rounded-lg border border-emerald-500/50 px-3 py-2 text-xs font-bold text-emerald-200 disabled:opacity-40">Send to Shelfline</button>
                      )}
                      <button
                        onClick={() => setDestPanelFor(destPanelFor === draft.id ? null : draft.id)}
                        className="rounded-lg border border-sky-500/50 bg-sky-500/10 px-3 py-2 text-xs font-bold text-sky-200 hover:bg-sky-500/20"
                      >
                        Destinations
                      </button>
                      {draft.status === "published" && draft.videoFilePath && (
                        <a href={draft.videoFilePath} className="rounded-lg border border-zinc-600 px-3 py-2 text-xs font-bold hover:bg-zinc-800">View video</a>
                      )}
                      {["ready_for_review", "approved", "published"].includes(draft.status) && (
                        <button
                          disabled={busy}
                          onClick={() => void generateVariants(draft)}
                          className="rounded-lg border border-sky-500/50 bg-sky-500/10 px-3 py-2 text-xs font-bold text-sky-200 hover:bg-sky-500/20 disabled:opacity-40"
                        >
                          {draft.siteVariants?.length ? "Refresh YouTube / TikTok / IG drafts" : "Make YouTube / TikTok / IG drafts"}
                        </button>
                      )}
                      {ebayListing && (
                        <button
                          disabled={busy}
                          onClick={() => void openEbayVideoPanel(draft)}
                          className={`rounded-lg border px-3 py-2 text-xs font-bold disabled:opacity-40 ${
                            savedEbayStatus === "live"
                              ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25"
                              : "border-amber-400/60 bg-amber-400/15 text-amber-200 hover:bg-amber-400/25"
                          }`}
                        >
                          {savedEbayStatus === "live"
                            ? "On eBay listing"
                            : savedEbayStatus === "checking"
                              ? "Put on eBay listing (checking…)"
                              : "Put on eBay listing"}
                        </button>
                      )}
                    </div>

                    {activeEbayPanel && ebayListing && (
                      <div className="mt-3 rounded-xl border border-amber-400/40 bg-amber-950/20 p-3.5 text-xs space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="font-bold text-amber-200">
                            Put on eBay listing · {ebayListing.title || ebayListing.listingId || ebayListing.sku}
                            {ebayListing.listingId ? ` (#${ebayListing.listingId})` : ""}
                          </p>
                          <button
                            type="button"
                            onClick={() => setEbayPanel(null)}
                            className="rounded border border-zinc-700 px-2 py-0.5 text-[11px] text-zinc-300 hover:bg-zinc-800"
                          >
                            Close
                          </button>
                        </div>

                        <p className="text-zinc-300">
                          Never automatic. Checks eBay video rules first (length, size, format, no outside links or contact info), uploads via eBay Media API, waits for eBay processing, then sets only the listing&apos;s <code className="text-amber-200">videoIds</code>. Tracked links stay on social posts only, never inside the eBay video.
                        </p>

                        {activeEbayPanel.loading && (
                          <p className="text-zinc-400">Checking eBay video rules…</p>
                        )}

                        {!activeEbayPanel.loading && activeEbayPanel.previewError && (
                          <div role="alert" className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-2.5 text-rose-100">
                            {activeEbayPanel.previewError}
                          </div>
                        )}

                        {!activeEbayPanel.loading && activeEbayPanel.preview?.ok && (
                          <div className="space-y-2">
                            <p className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-2 text-emerald-100">
                              eBay rules check passed: {activeEbayPanel.preview.video?.name} (
                              {((Number(activeEbayPanel.preview.video?.bytes || 0)) / 1048576).toFixed(1)} MB
                              {activeEbayPanel.preview.video?.probe?.durationSeconds
                                ? `, ${Math.round(activeEbayPanel.preview.video.probe.durationSeconds)}s`
                                : ""}
                              ). No outside links or contact info inside the video.
                              {activeEbayPanel.preview.video?.needsConversion
                                ? " An eBay-ready MP4 copy will be made automatically; your original file stays untouched."
                                : ""}
                            </p>

                            {activeEbayPanel.job?.status !== "live" && activeEbayPanel.job?.status !== "checking" && (
                              <>
                                <label className="flex items-start gap-2 rounded-lg border border-zinc-700 bg-zinc-950 p-2.5 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={activeEbayPanel.approvedYes}
                                    onChange={(e) =>
                                      setEbayPanel((cur) => (cur ? { ...cur, approvedYes: e.target.checked } : cur))
                                    }
                                    disabled={activeEbayPanel.sending}
                                    className="mt-0.5 accent-amber-400"
                                  />
                                  <span className="text-zinc-200">
                                    Yes, upload this video and put it on eBay listing{" "}
                                    <strong>{ebayListing.title || ebayListing.listingId || ebayListing.sku}</strong>.
                                  </span>
                                </label>
                                <div className="flex flex-wrap items-center gap-2">
                                  <button
                                    type="button"
                                    disabled={!activeEbayPanel.approvedYes || activeEbayPanel.sending}
                                    onClick={() => void confirmPutOnEbay(draft)}
                                    className="rounded-lg bg-amber-400 px-3.5 py-2 text-xs font-bold text-zinc-950 hover:bg-amber-300 disabled:opacity-40"
                                  >
                                    {activeEbayPanel.sending ? "Uploading to eBay…" : "Confirm & Put on eBay listing"}
                                  </button>
                                </div>
                              </>
                            )}
                          </div>
                        )}

                        {activeEbayPanel.job && (
                          <div className="space-y-1.5 rounded-lg border border-zinc-800 bg-zinc-950 p-2.5">
                            <p className="font-semibold text-zinc-200">
                              eBay video status: <span className="uppercase text-amber-200">{activeEbayPanel.job.status}</span>
                              {activeEbayPanel.job.ebayVideoId || activeEbayPanel.job.videoId
                                ? ` · ID ${activeEbayPanel.job.ebayVideoId || activeEbayPanel.job.videoId}`
                                : ""}
                            </p>
                            {Array.isArray(activeEbayPanel.job.steps) && activeEbayPanel.job.steps.length > 0 && (
                              <ul className="flex flex-wrap gap-2">
                                {activeEbayPanel.job.steps.map((s: any) => (
                                  <li
                                    key={s.key}
                                    className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${
                                      s.state === "done"
                                        ? "border-emerald-500/50 bg-emerald-500/10 text-emerald-200"
                                        : s.state === "active"
                                          ? "border-amber-400/50 bg-amber-400/10 text-amber-200"
                                          : s.state === "failed"
                                            ? "border-rose-500/50 bg-rose-500/10 text-rose-200"
                                            : "border-zinc-700 bg-zinc-900 text-zinc-400"
                                    }`}
                                  >
                                    {s.label}
                                  </li>
                                ))}
                              </ul>
                            )}
                            {activeEbayPanel.job.status === "checking" && (
                              <button
                                type="button"
                                disabled={activeEbayPanel.polling}
                                onClick={() => void pollDraftEbayVideo(draft.id, activeEbayPanel.job?.idempotencyKey || null)}
                                className="rounded border border-zinc-600 px-2.5 py-1 text-[11px] font-bold text-zinc-200 hover:bg-zinc-800 disabled:opacity-40"
                              >
                                {activeEbayPanel.polling ? "Checking eBay…" : "Check eBay status now"}
                              </button>
                            )}
                          </div>
                        )}

                        {activeEbayPanel.notice && (
                          <p role="status" className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-2 text-emerald-100">
                            {activeEbayPanel.notice}
                          </p>
                        )}
                        {activeEbayPanel.error && (
                          <p role="alert" className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-2 text-rose-100">
                            {activeEbayPanel.error}
                          </p>
                        )}
                      </div>
                    )}

                    {destPanelFor === draft.id && (
                      <div className="mt-3 rounded-xl border border-sky-500/30 bg-sky-950/20 p-3 text-xs space-y-2">
                        <p className="font-bold text-sky-200">Destinations for this draft</p>
                        {rule ? (
                          <>
                            <p className="text-zinc-300">
                              Default routing ({rule.category}): {rule.channelGroup || rule.channel?.name || "no channel"} →{" "}
                              {rule.sites.map((site) => site.label).join(", ")}.
                            </p>
                            <div className="flex flex-wrap gap-2">
                              {rule.sites.map((site) => (
                                <span key={site.site} className={modeChip(site.mode)}>
                                  {site.label}: {site.mode === "publish-ready" ? "can publish today" : site.mode === "package-only" ? "needs setup first" : "when it exists"}
                                </span>
                              ))}
                            </div>
                            <p className="text-zinc-400">
                              {rule.sites.some((s) => s.mode === "package-only" && s.needs) && (
                                <>Needs first: {rule.sites.filter((s) => s.needs).map((s) => `${s.label} — ${s.needs}`).join(" · ")}</>
                              )}
                            </p>
                          </>
                        ) : (
                          <p className="text-zinc-400">Routing defaults are only shown to the owner. This draft still sends to the channel chosen below.</p>
                        )}
                        <label className="block text-zinc-300">
                          Override channel for this draft:
                          <select
                            value={channelOverride[draft.id] || ""}
                            onChange={(e) => setChannelOverride({ ...channelOverride, [draft.id]: e.target.value })}
                            className="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-2 py-1.5 text-xs text-zinc-100"
                          >
                            <option value="">Use routing default{rule?.channelGroup ? ` (${rule.channelGroup})` : ""}</option>
                            {channels.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.name} {c.connected ? "(connected)" : "(not connected)"}
                              </option>
                            ))}
                          </select>
                        </label>
                        <p className="text-zinc-400">The override applies when you tap Send to Shelfline. Nothing posts by itself.</p>
                      </div>
                    )}

                    {Array.isArray(draft.siteVariants) && draft.siteVariants.length > 0 && (
                      <div className="mt-4 grid gap-3 border-t border-zinc-800 pt-4 sm:grid-cols-3">
                        {draft.siteVariants.map((variant) => (
                          <div key={variant.id} className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-3 text-xs space-y-2">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-bold text-zinc-100">{variant.siteLabel}</span>
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                                  variant.connected
                                    ? "bg-emerald-500/15 text-emerald-200 border border-emerald-500/40"
                                    : "bg-amber-500/15 text-amber-200 border border-amber-500/40"
                                }`}
                              >
                                {variant.connectionLabel}
                              </span>
                            </div>

                            {!variant.connected && (
                              <p className="text-[11px] text-amber-200">
                                Site is not connected.{" "}
                                <Link href={variant.signinHubUrl || "/signin"} className="underline font-bold">
                                  Open Sign-in Hub
                                </Link>
                              </p>
                            )}

                            {variant.title && <p className="font-semibold text-zinc-200">{variant.title}</p>}
                            <p className="whitespace-pre-line text-zinc-300 line-clamp-5">
                              {variant.description || variant.caption}
                            </p>

                            {variant.promotionalContent && (
                              <p className="rounded bg-zinc-950 px-2 py-1 text-[10px] font-semibold text-amber-300 border border-amber-500/30">
                                Label: {variant.promotionalContent.label}
                              </p>
                            )}

                            {variant.hashtags && variant.hashtags.length > 0 && (
                              <p className="text-[11px] text-zinc-400">{variant.hashtags.join(" ")}</p>
                            )}

                            <div className="flex items-center justify-between pt-1">
                              <span className="uppercase text-[10px] font-bold text-zinc-400">{variant.status}</span>
                              {!variant.approved && (
                                <button
                                  disabled={busy}
                                  onClick={() => void approveVariant(draft, variant.site)}
                                  className="rounded-md bg-emerald-400 px-2.5 py-1 text-[11px] font-bold text-zinc-950 disabled:opacity-40"
                                >
                                  Approve draft
                                </button>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>

        <footer className="rounded-2xl border border-zinc-800 p-4 text-xs leading-5 text-zinc-500">
          YouTube Data API uploads cost 1,600 quota units each (~6/day of a 10,000-unit project quota). Videos through an unaudited API project stay private until Google audits it. Channels: Cards (trading cards), Diecast (Hot Wheels/diecast). Prices are suggestions only.
        </footer>
      </div>
    </main>
  );
}
