import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/router";
import { requireSession, authedFetch } from "../lib/clientAuth";
import { TENANT_OAUTH_CHANNELS } from "../lib/clientOAuthConnect";
import { KEY_SITES, actionKindForRow, storageTextForRow } from "../lib/connectionKeySites";
import ReconnectBanner from "../components/ReconnectBanner";

// Connected Accounts: one page, every sales channel, green/red at a
// glance. "Log in once, stay logged in" — Joshua clicks Connect once per
// channel; from then on every feature (omni-lister, sync, the phone PWA)
// reads the same stored token, and this page's Refresh button (or a
// revisit) silently renews it before it expires. Nothing here is ever
// shown "Connected" without a real live API call proving it — same rule
// pages/channels.js and pages/social.js already follow.
//
// Two backing OAuth systems, both reused as-is (see the audit report for
// why building a third would be wrong):
//  - Marketplace listing channels (eBay/Etsy/Amazon/TikTok Shop/Shopify):
//    lib/channels/apiConnectors.js + pages/api/channels/{id}/{status,
//    disconnect}.js, tokens encrypted in Supabase's
//    tenant_marketplace_connections (never .env.local).
//  - Social/content channels: lib/socialMediaAuth.js plus the existing
//    social_media_credentials store; Pinterest uses the tenant-bound
//    pinterest_connections store and shared lib/pinterestTenant.js.
//
// Facebook Marketplace and Bonanza have no browser sign-in flow: they
// take a pasted key (Step 5). Their rows carry an Add key button — Josh
// pastes once, the key is tested with one read-only call, then saved in
// the existing encrypted vault (lib/connectionKeyVault.js). He never
// edits .env files and never needs to know where keys live; each row
// says in plain words where its key is stored.

const MARKETPLACE_IDS = ["ebay", "etsy", "amazon", "tiktok-shop", "shopify", "whatnot"];

const SOCIAL_LABELS = {
  "social-tiktok": "TikTok",
  "social-twitter": "X",
  "social-threads": "Threads",
  "social-linkedin": "LinkedIn",
  "social-instagram": "Instagram",
  "social-facebook": "Facebook",
};

// YouTube is rendered as its own channel list (one row per connected
// channel) instead of a single social row: Josh can connect several
// channels (Cards, Diecast, brand accounts ...), each with its own vault
// slot, status, auto-refresh and remove button.
const YOUTUBE_LABEL = "YouTube";

const LABELS = {
  ebay: "eBay",
  etsy: "Etsy",
  amazon: "Amazon Seller Central",
  "tiktok-shop": "TikTok Shop",
  shopify: "Shopify",
  whatnot: "Whatnot",
  facebook: "Facebook Marketplace",
  bonanza: "Bonanza",
  pinterest: "Pinterest",
};

// Plain statuses only: Working / Needs sign-in / Not used. An expiring
// login still reads Working (its row says when it expires).
const STATUS_META = {
  connected: { label: "Working", color: "#16a34a" },
  expiring_soon: { label: "Working", color: "#16a34a" },
  not_used: { label: "Not used", color: "#6b7280" },
  needs_login: { label: "Needs sign-in", color: "#dc2626" },
  not_available: { label: "Needs sign-in", color: "#6b7280" },
  checking: { label: "Checking…", color: "#6b7280" },
  error: { label: "Needs sign-in", color: "#dc2626" },
};

function displayLabel(id) {
  return LABELS[id] || SOCIAL_LABELS[id] || id;
}

function formatProofDate(iso) {
  const ts = Date.parse(iso || "");
  if (!Number.isFinite(ts)) return null;
  try {
    return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  } catch {
    return String(iso).slice(0, 10);
  }
}

function StatusPill({ status }) {
  const meta = STATUS_META[status] || STATUS_META.needs_login;
  return (
    <span style={{
      background: meta.color, color: "#fff", borderRadius: 999,
      padding: "2px 10px", fontSize: 12, fontWeight: 600, whiteSpace: "nowrap",
    }}>
      {meta.label}
    </span>
  );
}

// Paste-once key sites (Bonanza, Facebook Page): the row comes from the
// encrypted vault status (last read-only test baked in server-side). Only
// the last 4 characters of a saved key are ever shown.
function keySiteRow(id, status) {
  const label = LABELS[id];
  if (status?.configured) {
    return {
      label,
      status: status.status === "working" ? "connected" : "error",
      detail: status.detail || (status.status === "working" ? `${label} key is saved and checked out.` : `${label} key did not pass its last check.`),
      last4: status.last4 || null,
      canConnect: false,
      canDisconnect: false,
    };
  }
  return {
    label,
    status: "needs_login",
    detail: status?.source === "server settings"
      ? `${label} keys are saved in the server settings. Tap Add key to move them into the secure vault — no .env editing needed.`
      : `No key saved yet — tap Add key and paste the ${label} key${id === "bonanza" ? "s" : ""} once. It is checked right away and saved in the secure vault.`,
    canConnect: false,
    canDisconnect: false,
  };
}

function emptyKeyValues() {
  return Object.fromEntries(KEY_SITES.map((site) => [site.id, Object.fromEntries(site.fields.map((field) => [field.key, ""]))]));
}

function toMarketplaceRow(id, data) {
  if (!data.ok) {
    return { label: LABELS[id], status: "error", detail: data.error, canConnect: true, canDisconnect: false };
  }
  const live = data.live;
  if (live?.status === "connected") {
    return { label: LABELS[id], status: "connected", detail: live.detail, canConnect: true, canDisconnect: data.connected };
  }
  if (data.connected) {
    // A row exists but the live probe says it no longer works — never
    // silently drop this to "needs login" without saying why.
    return { label: LABELS[id], status: "error", detail: live?.detail || "Connected, but the live check failed.", canConnect: true, canDisconnect: true };
  }
  return { label: LABELS[id], status: "needs_login", detail: `Not connected yet.${live?.detail ? ` (${live.detail})` : ""}`, canConnect: true, canDisconnect: false };
}

function toFacebookRow(data) {
  // Real live status via testConnection() (?live=true) — never a static
  // "blocked" claim. No Connect button regardless of status: there's no
  // OAuth redirect flow to send a click to (see the file header comment)
  // — reconnecting is a manual Graph API Explorer process, not something
  // this page can trigger automatically or should retry on its own.
  if (!data.ok) {
    return { label: "Facebook Marketplace", status: "error", detail: data.error, canConnect: false, canDisconnect: false };
  }
  return {
    label: "Facebook Marketplace",
    status: data.status === "connected" ? "connected" : "error",
    detail: data.detail,
    canConnect: false,
    canDisconnect: false,
  };
}

const PINTEREST_REVIEW_URL = "https://developers.pinterest.com/apps/";
const PINTEREST_CALLBACK_MESSAGES = {
  trial: "Pinterest is still in Trial (sandbox) or the app has not been approved. Open the Pinterest developer app and request Standard access, then reconnect.",
  authorization_denied: "Pinterest sign-in was cancelled. Nothing was saved. Tap Connect when you are ready to approve it.",
  invalid_state: "The Pinterest sign-in link expired or was already used. Tap Connect to start again.",
  missing_code: "Pinterest did not return a sign-in code. Tap Connect to try again.",
  missing_permission: "Pinterest did not grant all requested permissions. Reconnect and approve boards:read, pins:read and pins:write.",
  connection_failed: "Pinterest sign-in could not be completed. Check the app settings and registered callback URL, then tap Connect again.",
};

function pinterestFixHref(value) {
  return value === PINTEREST_REVIEW_URL || (typeof value === "string" && value.startsWith("/connected-accounts") && !value.startsWith("//")) ? value : null;
}

function toPinterestRow(p) {
  if (!p) return { label: "Pinterest", status: "error", detail: "Could not load status.", canConnect: true, canDisconnect: false };
  if (p.reasonCode === "trial") return { label: "Pinterest", status: "error", detail: p.warning?.detail || p.live?.detail || PINTEREST_CALLBACK_MESSAGES.trial, canConnect: false, canDisconnect: false };
  if (p.live?.status === "expiring_soon") {
    return {
      label: "Pinterest",
      status: "expiring_soon",
      detail: p.live.detail,
      daysLeft: p.daysLeft || null,
      canConnect: true,
      canDisconnect: true,
    };
  }
  if (p.live?.status === "connected") {
    return { label: "Pinterest", status: "connected", detail: p.live.detail, canConnect: true, canDisconnect: true };
  }
  if (p.connected) {
    return { label: "Pinterest", status: "error", detail: p.live?.detail || "Connected, but the live check failed.", canConnect: true, canDisconnect: true };
  }
  return {
    label: "Pinterest",
    status: "needs_login",
    detail: p.live?.detail || (p.configured ? "App credentials are set up, but no account is connected yet." : "Pinterest sign-in is not configured yet. Add the Pinterest app ID and secret in the server settings."),
    canConnect: p.configured,
    canDisconnect: false,
  };
}

export default function ConnectedAccountsPage() {
  const router = useRouter();
  const reconnectStarted = useRef(false);
  const [rows, setRows] = useState({});
  const [lastPosts, setLastPosts] = useState({});
  const [tokenExpiry, setTokenExpiry] = useState({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState({});
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [thanksSite, setThanksSite] = useState("");
  const [whatnotToken, setWhatnotToken] = useState("");
  const [whatnotCategoryId, setWhatnotCategoryId] = useState("");
  const [whatnotDimensionProfileId, setWhatnotDimensionProfileId] = useState("");
  const [whatnotProfiles, setWhatnotProfiles] = useState([]);
  const [whatnotDraftSku, setWhatnotDraftSku] = useState("");
  const [pinterestBoards, setPinterestBoards] = useState([]);
  const [pinterestBoardId, setPinterestBoardId] = useState("");
  const [pinterestBoardName, setPinterestBoardName] = useState("");
  const [pinterestSavedBoardId, setPinterestSavedBoardId] = useState("");
  const [pinterestCanManage, setPinterestCanManage] = useState(false);
  const [pinterestIssue, setPinterestIssue] = useState(null);
  const [pinterestBoardIssue, setPinterestBoardIssue] = useState(null);
  const [youtubeChannels, setYoutubeChannels] = useState([]);
  const [youtubeLoading, setYoutubeLoading] = useState(false);
  const [youtubeRemoving, setYoutubeRemoving] = useState(null);
  const [youtubeSelectPending, setYoutubeSelectPending] = useState(false);
  const [youtubePendingChannels, setYoutubePendingChannels] = useState([]);
  const [keySites, setKeySites] = useState({});
  const [keyFormOpen, setKeyFormOpen] = useState({});
  const [keyValues, setKeyValues] = useState(emptyKeyValues);
  const [keyNotice, setKeyNotice] = useState({});

  const fetchKeySites = useCallback(async () => {
    try {
      const response = await authedFetch("/api/buddy/connection-keys");
      const data = await response.json();
      if (!data.ok) return {};
      const map = {};
      for (const site of data.sites || []) map[site.id] = site;
      setKeySites(map);
      return map;
    } catch {
      return {};
    }
  }, []);

  // Load this user's connected YouTube channels (one row per channel) with
  // per-channel live status. Replaces the single social-youtube row.
  const loadYouTubeChannels = useCallback(async () => {
    setYoutubeLoading(true);
    try {
      const response = await authedFetch("/api/social/youtube/status?live=true");
      const data = await response.json();
      if (data.ok) setYoutubeChannels(Array.isArray(data.channels) ? data.channels : []);
      else setYoutubeChannels([]);
    } catch {
      setYoutubeChannels([]);
    } finally {
      setYoutubeLoading(false);
    }
  }, []);

  // List the pending YouTube channel selection (after OAuth with several
  // channels) so Josh can pick exactly one to connect.
  const loadYouTubePendingChannels = useCallback(async () => {
    try {
      const response = await authedFetch("/api/social/youtube/select-channel");
      const data = await response.json();
      if (data.ok) setYoutubePendingChannels(Array.isArray(data.channels) ? data.channels : []);
      else setYoutubePendingChannels([]);
    } catch {
      setYoutubePendingChannels([]);
    }
  }, []);

  const handleSelectYouTubeChannel = async (channelId) => {
    setBusy((prev) => ({ ...prev, [channelId]: "connecting" }));
    setError("");
    try {
      const response = await authedFetch("/api/social/youtube/select-channel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channelId }),
      });
      const data = await response.json();
      if (!data.ok) throw new Error(data.error || "Could not connect that channel.");
      setNotice(`Connected YouTube channel "${data.channel?.channelTitle || channelId}".`);
      setYoutubeSelectPending(false);
      setYoutubePendingChannels([]);
      await loadYouTubeChannels();
    } catch (err) {
      setError(err.message || "Could not connect that channel.");
    } finally {
      setBusy((prev) => ({ ...prev, [channelId]: null }));
    }
  };

  const handleRemoveYouTubeChannel = async (channelId, channelTitle) => {
    if (!window.confirm(`Remove the YouTube channel "${channelTitle || channelId}"? Videos posted to it will stop until you reconnect.`)) return;
    setYoutubeRemoving(channelId);
    setError("");
    try {
      const response = await authedFetch("/api/social/disconnect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ platform: "youtube", channelId }),
      });
      const data = await response.json();
      if (!data.ok) throw new Error(data.error || "Could not remove that channel.");
      setNotice(`Removed YouTube channel "${channelTitle || channelId}".`);
      await loadYouTubeChannels();
    } catch (err) {
      setError(err.message || "Could not remove that channel.");
    } finally {
      setYoutubeRemoving(null);
    }
  };

  const checkOne = useCallback(async (id, { retest = false } = {}) => {
    if (id === "social-youtube") {
      await loadYouTubeChannels();
      return;
    }
    if (["amazon", "etsy", "tiktok-shop"].includes(id)) {
      const label = LABELS[id];
      setRows((prev) => ({ ...prev, [id]: { label, status: "not_used", detail: `${label} is not used for this workspace.`, canConnect: false, canDisconnect: false } }));
      return;
    }
    setBusy((prev) => ({ ...prev, [id]: "checking" }));
    try {
      if (id.startsWith("social-")) {
        const platformId = id.slice("social-".length);
        const response = await authedFetch("/api/social/status?live=true");
        const data = await response.json();
        if (!data.ok) throw new Error(data.error || "Could not check social login.");
        const item = data.platforms.find((platform) => platform.id === platformId);
        const liveStatus = item?.live?.status;
        const status = liveStatus === "connected" ? "connected" : liveStatus === "expiring_soon" ? "expiring_soon" : item?.connected ? "error" : "needs_login";
        setRows((prev) => ({ ...prev, [id]: { label: SOCIAL_LABELS[id], status, daysLeft: item?.daysLeft || item?.live?.daysLeft || null, detail: item?.live?.detail || (item?.connected ? "Login needs attention." : "Not connected yet."), canConnect: Boolean(item?.configured), canDisconnect: false } }));
      } else if (id === "whatnot") {
        const res = await authedFetch("/api/channels/whatnot/status?live=true");
        const data = await res.json();
        if (!data.ok) throw new Error(data.error);
        const live = data.live?.status === "connected";
        setRows((prev) => ({ ...prev, whatnot: { label: LABELS.whatnot, status: live ? "connected" : data.connected ? "error" : "needs_login", detail: data.live?.detail || (data.connected ? "Saved token needs attention." : "No Whatnot personal access token is connected."), canConnect: true, canDisconnect: Boolean(data.connected) } }));
        if (data.settings) {
          setWhatnotCategoryId(data.settings.categoryId || "");
          setWhatnotDimensionProfileId(data.settings.dimensionProfileId || "");
        }
        if (data.connected) {
          const profileResponse = await authedFetch("/api/channels/whatnot/shipping-profiles");
          const profileData = await profileResponse.json();
          if (profileData.ok) setWhatnotProfiles(profileData.profiles || []);
        }
      } else if (id === "pinterest") {
        const res = await authedFetch("/api/channels/pinterest/status");
        const data = await res.json();
        if (!data.ok) throw new Error(data.error);
        setRows((prev) => ({ ...prev, pinterest: toPinterestRow(data) }));
        setPinterestBoardId(data.selectedBoardId || "");
        setPinterestSavedBoardId(data.selectedBoardId || "");
        setPinterestBoardName(data.selectedBoardName || "");
        setPinterestCanManage(Boolean(data.connected && data.source !== "env"));
        setPinterestIssue((prev) => data.warning || data.reasonCode ? { detail: data.warning?.detail || data.live?.detail, fixUrl: data.warning?.fixUrl || data.fixUrl, reasonCode: data.reasonCode } : prev?.callback ? prev : null);
        setPinterestBoardIssue(null);
        if (data.connected && data.source !== "env") {
          const boardRes = await authedFetch("/api/channels/pinterest/boards");
          const boardData = await boardRes.json();
          if (boardData.ok) {
            setPinterestBoards(boardData.boards || []);
            const pickedId = boardData.selectedBoardId || data.selectedBoardId || "";
            setPinterestBoardId(pickedId);
            setPinterestSavedBoardId(pickedId);
            const picked = (boardData.boards || []).find((b) => b.id === pickedId);
            if (picked?.name) setPinterestBoardName(picked.name);
          } else {
            setPinterestBoards([]);
            setPinterestBoardIssue({ detail: boardData.error || "Pinterest boards could not be loaded. Tap Re-check to try again.", fixUrl: boardData.fixUrl });
          }
        } else {
          setPinterestBoards([]);
        }
      } else if (id === "facebook") {
        const sites = await fetchKeySites();
        if (sites.facebook?.configured) {
          if (retest) {
            const tested = await authedFetch("/api/buddy/connection-keys", {
              method: "POST", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ siteId: "facebook", action: "retest" }),
            }).catch(() => null);
            const result = tested ? await tested.json().catch(() => null) : null;
            if (result?.ok) {
              setRows((prev) => ({ ...prev, facebook: { label: LABELS.facebook, status: "connected", detail: result.detail, last4: result.last4 || null, canConnect: false, canDisconnect: false } }));
              setKeyNotice((prev) => ({ ...prev, facebook: { kind: "ok", text: `Working — the saved key passed its read-only check (ends ••••${result.last4}).` } }));
              await fetchKeySites();
              return;
            }
            if (result && !result.retryable) {
              setRows((prev) => ({ ...prev, facebook: { label: LABELS.facebook, status: "error", detail: result.error || "Facebook did not accept the saved key.", last4: sites.facebook.last4 || null, canConnect: false, canDisconnect: false } }));
              setKeyNotice((prev) => ({ ...prev, facebook: { kind: "err", text: result.error || "The saved key did not pass." } }));
              await fetchKeySites();
              return;
            }
            setKeyNotice((prev) => ({ ...prev, facebook: { kind: "err", text: "Facebook could not be reached just now — the saved key was not re-checked." } }));
          }
          setRows((prev) => ({ ...prev, facebook: keySiteRow("facebook", sites.facebook) }));
        } else {
          const res = await authedFetch("/api/channels/facebook/status?live=true");
          const data = await res.json();
          setRows((prev) => ({ ...prev, facebook: toFacebookRow(data) }));
        }
      } else if (id === "bonanza") {
        const sites = await fetchKeySites();
        if (retest && sites.bonanza?.configured) {
          const tested = await authedFetch("/api/buddy/connection-keys", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ siteId: "bonanza", action: "retest" }),
          }).catch(() => null);
          const result = tested ? await tested.json().catch(() => null) : null;
          if (result?.ok) {
            setRows((prev) => ({ ...prev, bonanza: { label: LABELS.bonanza, status: "connected", detail: result.detail, last4: result.last4 || null, canConnect: false, canDisconnect: false } }));
            setKeyNotice((prev) => ({ ...prev, bonanza: { kind: "ok", text: `Working — the saved keys passed the read-only check (ends ••••${result.last4}).` } }));
            await fetchKeySites();
            return;
          }
          if (result && !result.retryable) {
            setRows((prev) => ({ ...prev, bonanza: { label: LABELS.bonanza, status: "error", detail: result.error || "Bonanza did not accept the saved keys.", last4: sites.bonanza.last4 || null, canConnect: false, canDisconnect: false } }));
            setKeyNotice((prev) => ({ ...prev, bonanza: { kind: "err", text: result.error || "The saved keys did not pass." } }));
            await fetchKeySites();
            return;
          }
          setKeyNotice((prev) => ({ ...prev, bonanza: { kind: "err", text: "Bonanza could not be reached just now — the saved keys were not re-checked." } }));
        }
        setRows((prev) => ({ ...prev, bonanza: keySiteRow("bonanza", sites.bonanza) }));
      } else {
        const res = await authedFetch(`/api/channels/${id}/status?live=true`);
        const data = await res.json();
        setRows((prev) => ({ ...prev, [id]: toMarketplaceRow(id, data) }));
      }
    } catch (err) {
      setRows((prev) => ({ ...prev, [id]: { label: displayLabel(id), status: "error", detail: err.message, canConnect: true, canDisconnect: false } }));
    } finally {
      setBusy((prev) => ({ ...prev, [id]: null }));
    }
  }, [fetchKeySites]);

  const loadProof = useCallback(async () => {
    try {
      const response = await authedFetch("/api/buddy/connection-health?proof=1");
      const data = await response.json();
      if (data.ok) {
        setLastPosts(data.lastPosts || {});
        setTokenExpiry(data.tokenExpiry || {});
      }
    } catch {
      // Proof data is supplemental; live account checks remain authoritative.
    }
  }, []);

  const checkSocialAll = useCallback(async () => {
    try {
      const response = await authedFetch("/api/social/status?live=true");
      const data = await response.json();
      if (!data.ok) throw new Error(data.error || "Could not check social logins.");
      const socialRows = {};
      for (const [id, label] of Object.entries(SOCIAL_LABELS)) {
        const platformId = id.slice("social-".length);
        const item = data.platforms.find((platform) => platform.id === platformId);
        const liveStatus = item?.live?.status;
        const status = liveStatus === "connected" ? "connected" : liveStatus === "expiring_soon" ? "expiring_soon" : item?.connected ? "error" : "needs_login";
        socialRows[id] = { label, status, daysLeft: item?.daysLeft || item?.live?.daysLeft || null, detail: item?.live?.detail || (item?.connected ? "Login needs attention." : "Not connected yet."), canConnect: Boolean(item?.configured), canDisconnect: false };
      }
      setRows((prev) => ({ ...prev, ...socialRows }));
    } catch (err) {
      setError(err.message || "Could not check social logins.");
    }
  }, []);

  const checkAll = useCallback(async () => {
    setLoading(true);
    setError("");
    await Promise.all([
      ...MARKETPLACE_IDS.map(checkOne),
      checkOne("facebook"),
      checkOne("bonanza"),
      checkOne("pinterest"),
      loadProof(),
      loadYouTubeChannels(),
    ]);
    await checkSocialAll();
    setLoading(false);
  }, [checkOne, checkSocialAll, loadProof, loadYouTubeChannels]);

  useEffect(() => {
    if (!requireSession(window.location.pathname + window.location.search)) return;
    const params = new URLSearchParams(window.location.search);
    const connectedParam = params.get("connected");
    if (params.get("pinterest") === "connected") {
      setThanksSite("Pinterest");
      setNotice("Pinterest connected successfully. Pick your default board below if you have not chosen one yet.");
    } else if (connectedParam === "social-youtube") {
      setThanksSite(YOUTUBE_LABEL);
      setNotice(`${YOUTUBE_LABEL} is connected. Pick which channel to use below if you have more than one.`);
    } else if (connectedParam) {
      setThanksSite(displayLabel(connectedParam));
      setNotice(`${displayLabel(connectedParam)} is connected and Boss Listers will keep it logged in automatically.`);
    } else if (params.get("ebay") === "connected") {
      setThanksSite("eBay");
    } else if (params.get("shopify") === "connected") {
      setThanksSite("Shopify");
    }
    if (params.get("youtube_select") === "1") {
      setYoutubeSelectPending(true);
      loadYouTubePendingChannels();
    }
    const pinterestError = params.get("pinterest_error");
    if (pinterestError) {
      const detail = PINTEREST_CALLBACK_MESSAGES[pinterestError] || PINTEREST_CALLBACK_MESSAGES.connection_failed;
      setPinterestIssue({ detail, fixUrl: pinterestError === "trial" || pinterestError === "missing_permission" ? PINTEREST_REVIEW_URL : "/connected-accounts?connect=pinterest", reasonCode: pinterestError, callback: true });
    }
    if (params.get("connect_error")) setError(`Could not finish connecting ${displayLabel(params.get("connect_error"))}. Tap Reconnect to try again.`);
    checkAll();
  }, [checkAll, loadYouTubePendingChannels]);

  async function handleConnect(id) {
    if (id.startsWith("social-")) {
      const platform = id.slice("social-".length);
      setBusy((prev) => ({ ...prev, [id]: "connecting" }));
      try {
        const response = await authedFetch(`/api/oauth/authorize?platform=${encodeURIComponent(platform)}&returnTo=connected-accounts`);
        const data = await response.json();
        if (!response.ok || !data.ok || !data.authUrl) throw new Error(data.error || "Could not start sign-in.");
        window.location.href = data.authUrl;
      } catch (err) {
        setError(err.message || "Could not start sign-in.");
        setBusy((prev) => ({ ...prev, [id]: null }));
      }
      return;
    }
    if (id === "whatnot") {
      if (!whatnotToken) { setError("Paste the Whatnot personal access token first."); return; }
      setBusy((prev) => ({ ...prev, whatnot: "connecting" }));
      setError("");
      const token = whatnotToken;
      try {
        const response = await authedFetch("/api/channels/whatnot/connect", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ personalAccessToken: token, categoryId: whatnotCategoryId, dimensionProfileId: whatnotDimensionProfileId }),
        });
        const data = await response.json();
        setWhatnotToken("");
        if (!data.ok) throw new Error(data.error || "Could not connect Whatnot.");
        setNotice(`Whatnot connected${data.accountIdentifier ? ` as ${data.accountIdentifier}` : ""}. The personal access token is stored encrypted and is not shown again.`);
        await checkOne("whatnot");
      } catch (err) {
        setWhatnotToken("");
        setError(err.message || "Could not connect Whatnot.");
      } finally {
        setBusy((prev) => ({ ...prev, whatnot: null }));
      }
      return;
    }
    if (id === "pinterest") {
      setBusy((prev) => ({ ...prev, pinterest: "connecting" }));
      setPinterestIssue(null);
      try {
        const boardsWrite = new URLSearchParams(window.location.search).get("boardsWrite") === "1";
        const res = await authedFetch(`/api/channels/pinterest/connect${boardsWrite ? "?boardsWrite=1" : ""}`);
        const data = await res.json();
        if (!data.ok || !data.authUrl) {
          setPinterestIssue({ detail: data.error || "Could not start Pinterest sign-in.", fixUrl: data.fixUrl });
          return;
        }
        window.location.href = data.authUrl;
      } catch (err) {
        setPinterestIssue({ detail: err.message || "Could not start Pinterest sign-in. Try again.", fixUrl: "/connected-accounts?connect=pinterest" });
      } finally {
        setBusy((prev) => ({ ...prev, pinterest: null }));
      }
      return;
    }
    TENANT_OAUTH_CHANNELS[id]?.connectFn();
  }

  // Paste-once key save (Bonanza / Facebook Page): the server tests the
  // key with one read-only call and saves it only if the site accepts it.
  // Pasted values are cleared from this page the moment the answer comes
  // back, win or lose, and only the last 4 characters are ever shown.
  async function handleSaveKey(id) {
    const site = KEY_SITES.find((entry) => entry.id === id);
    if (!site) return;
    const clearValues = () => setKeyValues((prev) => ({ ...prev, [id]: Object.fromEntries(site.fields.map((field) => [field.key, ""])) }));
    setBusy((prev) => ({ ...prev, [id]: "savingKey" }));
    setError("");
    setKeyNotice((prev) => ({ ...prev, [id]: null }));
    try {
      const response = await authedFetch("/api/buddy/connection-keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ siteId: id, values: keyValues[id] || {} }),
      });
      const data = await response.json();
      clearValues();
      if (data.ok) {
        setRows((prev) => ({ ...prev, [id]: { label: LABELS[id], status: "connected", detail: data.detail, last4: data.last4 || null, canConnect: false, canDisconnect: false } }));
        setKeyNotice((prev) => ({ ...prev, [id]: { kind: "ok", text: `Working — key saved in the secure vault (ends ••••${data.last4}).` } }));
        setKeyFormOpen((prev) => ({ ...prev, [id]: false }));
        await fetchKeySites();
      } else {
        const text = data.error || "That key did not check out. Nothing was saved.";
        setRows((prev) => ({ ...prev, [id]: { label: LABELS[id], status: "error", detail: text, canConnect: false, canDisconnect: false } }));
        setKeyNotice((prev) => ({ ...prev, [id]: { kind: "err", text: `Not saved — ${text}` } }));
      }
    } catch {
      clearValues();
      const text = "the check could not finish just now. Tap Add key and try again in a minute.";
      setRows((prev) => ({ ...prev, [id]: { label: LABELS[id], status: "error", detail: `Not saved — ${text}`, canConnect: false, canDisconnect: false } }));
      setKeyNotice((prev) => ({ ...prev, [id]: { kind: "err", text: `Not saved — ${text}` } }));
    } finally {
      setBusy((prev) => ({ ...prev, [id]: null }));
    }
  }

  // Alerts and phone shortcuts may deep-link straight to this page. Reuse the
  // same existing OAuth launchers as the Connect buttons, once per visit.
  useEffect(() => {
    if (!router.isReady || !requireSession(window.location.pathname + window.location.search) || reconnectStarted.current) return;
    const requested = typeof router.query.connect === "string" ? router.query.connect : "";
    if (!requested) return;
    if (["amazon", "etsy", "tiktok-shop"].includes(requested)) return;
    if (requested === "pinterest") {
      if (!rows.pinterest) return;
      if (router.query.boardsWrite !== "1" && ["connected", "expiring_soon"].includes(rows.pinterest.status)) {
        reconnectStarted.current = true;
        document.getElementById("pinterest")?.scrollIntoView({ block: "center" });
        return;
      }
      if (pinterestIssue?.fixUrl === PINTEREST_REVIEW_URL) return;
    }
    if (["bonanza", "facebook", "whatnot"].includes(requested)) {
      // Paste-key sites: open the Add key form instead of a sign-in flow.
      reconnectStarted.current = true;
      setKeyFormOpen((prev) => ({ ...prev, [requested]: true }));
      document.getElementById(requested)?.scrollIntoView({ block: "center" });
      return;
    }
    if (requested.startsWith("social-") || requested === "pinterest" || TENANT_OAUTH_CHANNELS[requested]) {
      reconnectStarted.current = true;
      void handleConnect(requested);
    }
  }, [router.isReady, router.query.connect, router.query.boardsWrite, rows.pinterest, pinterestIssue]);

  async function handleSavePinterestBoard() {
    if (!pinterestBoardId) { setError("Choose a Pinterest board first."); return; }
    setBusy((prev) => ({ ...prev, pinterest: "savingBoard" }));
    setError("");
    try {
      const response = await authedFetch("/api/channels/pinterest/boards", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ boardId: pinterestBoardId }),
      });
      const data = await response.json();
      if (!response.ok || !data.ok) {
        setPinterestBoardIssue({ detail: data.error || "Could not save Pinterest board.", fixUrl: data.fixUrl });
        return;
      }
      setPinterestSavedBoardId(data.selectedBoardId || pinterestBoardId);
      setPinterestBoardName(data.boardName || "");
      setPinterestBoardIssue(null);
      setRows((prev) => ({ ...prev, pinterest: { ...prev.pinterest, detail: `Pinterest is connected${data.boardName ? ` (board: ${data.boardName})` : " (board saved)"}.` } }));
      setNotice(`Pinterest board saved${data.boardName ? `: ${data.boardName}` : ""}.`);
    } catch (err) {
      setPinterestBoardIssue({ detail: err.message || "Could not save Pinterest board." });
    } finally {
      setBusy((prev) => ({ ...prev, pinterest: null }));
    }
  }

  async function handleSaveWhatnotSettings() {
    setBusy((prev) => ({ ...prev, whatnot: "saving" }));
    setError("");
    try {
      const response = await authedFetch("/api/channels/whatnot/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ categoryId: whatnotCategoryId, dimensionProfileId: whatnotDimensionProfileId }),
      });
      const data = await response.json();
      if (!data.ok) throw new Error(data.error || "Could not save Whatnot settings.");
      setNotice("Whatnot draft defaults saved.");
    } catch (err) {
      setError(err.message || "Could not save Whatnot settings.");
    } finally {
      setBusy((prev) => ({ ...prev, whatnot: null }));
    }
  }

  async function handleCreateWhatnotDraft() {
    const sku = whatnotDraftSku.trim();
    if (!sku) { setError("Enter the inventory SKU to create a Whatnot draft."); return; }
    if (!confirm(`Create a Whatnot product draft for SKU ${sku}? It will not be published or added to a show.`)) return;
    setBusy((prev) => ({ ...prev, whatnot: "creatingDraft" }));
    setError(""); setNotice("");
    try {
      const response = await authedFetch("/api/channels/whatnot/create-listing", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sku, confirm: "CREATE_WHATNOT_DRAFT" }),
      });
      const data = await response.json();
      if (!data.ok) throw new Error(data.error || "Could not create the Whatnot draft.");
      setNotice(data.reused
        ? `A matching Whatnot product already exists for ${sku}. No remote fields were changed; review its status in Whatnot.`
        : `Whatnot draft created for ${sku}. It was not published or added to a show.`);
    } catch (err) {
      setError(err.message || "Could not create the Whatnot draft.");
    } finally {
      setBusy((prev) => ({ ...prev, whatnot: null }));
    }
  }

  async function handleDisconnect(id) {
    if (!confirm(`Disconnect ${LABELS[id]}? Listing and sync through it will stop working until you reconnect.`)) return;
    setBusy((prev) => ({ ...prev, [id]: "disconnecting" }));
    setError("");
    try {
      const path = id === "pinterest" ? "/api/channels/pinterest/disconnect" : `/api/channels/${id}/disconnect`;
      const res = await authedFetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: id === "pinterest" ? JSON.stringify({ platform: "pinterest" }) : undefined,
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error);
      await checkOne(id);
    } catch (err) {
      setError(err.message);
      setBusy((prev) => ({ ...prev, [id]: null }));
    }
  }

  const orderedIds = [...MARKETPLACE_IDS, "facebook", "bonanza", "pinterest", ...Object.keys(SOCIAL_LABELS)];
  const summaryCounts = orderedIds.reduce(
    (acc, id) => {
      const row = rows[id];
      const status = row?.status === "connected" && tokenExpiry[id]?.expiringSoon ? "expiring_soon" : row?.status;
      if (status === "connected") acc.working += 1;
      else if (status === "expiring_soon") acc.expiring += 1;
      else if (status === "not_used") acc.notUsed += 1;
      else if (status === "error" || status === "needs_login") acc.needsTap += 1;
      return acc;
    },
    { working: 0, expiring: 0, needsTap: 0, notUsed: 0 },
  );

  return (
    <div className="app-shell">
      <ReconnectBanner />
      <header className="topbar">
        <div>
          <p className="eyebrow">Boss Listers</p>
          <h1>Connections</h1>
        </div>
        <nav>
          <Link className="nav-link" href="/command">Command</Link>
          <Link className="nav-link" href="/">Stager</Link>
          <Link className="nav-link" href="/setup-guide">Setup guide</Link>
          <Link className="nav-link" href="/channels">Channels (detail)</Link>
          <Link className="nav-link" href="/social">Social (detail)</Link>
          <Link className="nav-link" href="/key-station">Key Station</Link>
        </nav>
      </header>

      {thanksSite && (
        <div
          role="status"
          style={{
            background: "#ecfdf5",
            border: "1px solid #86efac",
            borderRadius: 10,
            padding: "14px 16px",
            marginBottom: 16,
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 12,
            flexWrap: "wrap",
          }}
        >
          <div>
            <strong style={{ color: "#166534", display: "block", fontSize: 16 }}>
              Connected, thanks!
            </strong>
            <span style={{ color: "#14532d", fontSize: 14 }}>
              {thanksSite} is linked. Boss Listers will refresh it automatically from now on.
            </span>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <Link className="nav-link" href="/command">Back to Command</Link>
            <button type="button" onClick={() => setThanksSite("")} style={{ fontSize: 12 }}>Dismiss</button>
          </div>
        </div>
      )}

      <p className="panel-sub">
        Connect each site once. Boss Listers keeps logins alive automatically, warns you 3 days before a fixed end date, and emails your phone the moment one needs sign-in. Sites that take a pasted key have an Add key button — paste once, it is checked right away and saved in the secure vault. No .env files to edit, ever. Amazon, Etsy, and TikTok Shop are marked Not used.
      </p>

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 16 }}>
        <button type="button" onClick={checkAll} disabled={loading}>
          {loading ? "Checking all…" : "Refresh all"}
        </button>
        <span style={{ fontSize: 13, color: "#166534", fontWeight: 600 }}>{summaryCounts.working} working</span>
        {summaryCounts.needsTap > 0 && (
          <span style={{ fontSize: 13, color: "#dc2626", fontWeight: 600 }}>{summaryCounts.needsTap} needs sign-in</span>
        )}
        {summaryCounts.expiring > 0 && (
          <span style={{ fontSize: 13, color: "#b45309", fontWeight: 600 }}>{summaryCounts.expiring} expiring soon</span>
        )}
        <span style={{ fontSize: 13, color: "#6b7280" }}>{summaryCounts.notUsed} not used</span>
      </div>

      {error && <p role="alert" style={{ color: "#dc2626" }}>{error}</p>}
      {notice && !thanksSite && <p role="status" style={{ color: "#166534" }}>{notice}</p>}

      <div className="platform-grid">
        {orderedIds.map((id) => {
          const baseRow = rows[id] || { label: displayLabel(id), status: "checking", detail: "Checking…", canConnect: false, canDisconnect: false };
          const expiry = tokenExpiry[id];
          const isExpiring = baseRow.status === "expiring_soon" || (baseRow.status === "connected" && expiry?.expiringSoon);
          const effectiveStatus = isExpiring ? "expiring_soon" : baseRow.status;
          const daysLeft = baseRow.daysLeft || expiry?.daysLeft || null;
          const row = { ...baseRow, status: effectiveStatus };
          const proof = lastPosts[id] || null;
          const proofDate = proof ? formatProofDate(proof.postedAt) : null;
          const isNotUsed = row.status === "not_used";
          const isBusy = Boolean(busy[id]);
          return (
            <div key={id} id={id} className="panel" style={{ padding: 14, opacity: isNotUsed ? 0.72 : 1 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <strong>{row.label}</strong>
                <StatusPill status={row.status} />
              </div>
              <p style={{ fontSize: 13, color: "#4b5563", minHeight: 36 }}>{row.detail}</p>
              {id === "pinterest" && pinterestIssue && (
                <p role="alert" style={{ fontSize: 13, color: "#b45309" }}>
                  {pinterestIssue.detail} {pinterestFixHref(pinterestIssue.fixUrl) && <a href={pinterestFixHref(pinterestIssue.fixUrl)} target={pinterestIssue.fixUrl === PINTEREST_REVIEW_URL ? "_blank" : undefined} rel="noreferrer" style={{ textDecoration: "underline", fontWeight: 700 }}>{pinterestIssue.fixUrl === PINTEREST_REVIEW_URL ? "Open Pinterest developer app" : "Open Pinterest sign-in"}</a>}
                </p>
              )}
              {isExpiring && (
                <p style={{ fontSize: 12, color: "#b45309", margin: "0 0 8px", fontWeight: 600 }}>
                  Expires {daysLeft ? `in ${daysLeft} day${daysLeft === 1 ? "" : "s"}` : "within 3 days"} — tap Reconnect so it does not stop on a posting day.
                </p>
              )}
              {!isNotUsed && (
                <p style={{ fontSize: 12, color: "#374151", margin: "0 0 10px" }}>
                  {proof && proofDate ? (
                    <>
                      Last real {proof.kind === "post" ? "post" : "listing"}: <strong>{proofDate}</strong>
                      {proof.url && (
                        <>
                          {" — "}
                          <a href={proof.url} target="_blank" rel="noreferrer" style={{ color: "#2563eb", textDecoration: "underline" }}>
                            View live
                          </a>
                        </>
                      )}
                    </>
                  ) : (
                    <span style={{ color: "#6b7280" }}>
                      Last real {id.startsWith("social-") || id === "pinterest" ? "post" : "listing"}: none recorded yet
                    </span>
                  )}
                </p>
              )}
              <p style={{ fontSize: 11, color: "#6b7280", margin: "0 0 10px" }}>
                Where the key lives: {storageTextForRow(id)}
                {keySites[id]?.configured && keySites[id]?.last4 ? <> Saved key ends in ••••{keySites[id].last4}.</> : null}
                {row.last4 ? <> Saved key ends in ••••{row.last4}.</> : null}
              </p>
              {keyNotice[id] && (
                <p role={keyNotice[id].kind === "ok" ? "status" : "alert"} style={{ fontSize: 13, color: keyNotice[id].kind === "ok" ? "#166534" : "#dc2626", margin: "0 0 10px", fontWeight: 600 }}>
                  {keyNotice[id].text}
                </p>
              )}
              {id === "pinterest" && pinterestCanManage && (
                <div style={{ display: "grid", gap: 6, margin: "8px 0 12px" }}>
                  <div style={{ fontSize: 12, color: pinterestSavedBoardId ? "#166534" : "#b45309", fontWeight: 600 }}>
                    {pinterestSavedBoardId
                      ? `Saved board: ${pinterestBoardName || pinterestSavedBoardId}`
                      : "No board picked yet — choose a board below and tap Save board."}
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) auto", gap: 8, alignItems: "end" }}>
                    <label style={{ display: "grid", gap: 4, fontSize: 12 }}>Default Pinterest board
                      <select value={pinterestBoardId} onChange={(event) => setPinterestBoardId(event.target.value)} style={{ padding: 8 }}>
                        <option value="">Choose a board</option>
                        {pinterestSavedBoardId && !pinterestBoards.some((board) => board.id === pinterestSavedBoardId) && <option value={pinterestSavedBoardId}>{pinterestBoardName || pinterestSavedBoardId}</option>}
                        {pinterestBoards.map((board) => <option key={board.id} value={board.id}>{board.name}</option>)}
                      </select>
                    </label>
                    <button type="button" disabled={isBusy || !pinterestBoardId || pinterestBoardId === pinterestSavedBoardId} onClick={handleSavePinterestBoard}>
                      {busy.pinterest === "savingBoard" ? "Saving…" : "Save board"}
                    </button>
                  </div>
                  {pinterestBoardIssue ? <p role="alert" style={{ fontSize: 12, color: "#b45309" }}>{pinterestBoardIssue.detail} {pinterestFixHref(pinterestBoardIssue.fixUrl) && <a href={pinterestFixHref(pinterestBoardIssue.fixUrl)} target={pinterestBoardIssue.fixUrl === PINTEREST_REVIEW_URL ? "_blank" : undefined} rel="noreferrer" style={{ textDecoration: "underline" }}>Fix Pinterest access</a>}</p> : !pinterestBoards.length && !isBusy && <p style={{ fontSize: 12, color: "#6b7280" }}>No Pinterest boards found for this account. Create one in Pinterest, then tap Re-check.</p>}
                </div>
              )}
              {id === "whatnot" && (
                <div style={{ display: "grid", gap: 8, margin: "8px 0 12px" }}>
                  {keyFormOpen.whatnot && (
                    <>
                  <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
                    Whatnot personal access token
                    <input type="password" autoComplete="new-password" value={whatnotToken} onChange={(event) => setWhatnotToken(event.target.value)} placeholder="Paste token, never shown again" style={{ padding: 8 }} />
                  </label>
                  <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
                    Default Whatnot category ID
                    <input type="text" inputMode="numeric" value={whatnotCategoryId} onChange={(event) => setWhatnotCategoryId(event.target.value)} placeholder="Category ID from Whatnot" style={{ padding: 8 }} />
                  </label>
                  <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
                    Default shipping profile
                    {whatnotProfiles.length ? (
                      <select value={whatnotDimensionProfileId} onChange={(event) => setWhatnotDimensionProfileId(event.target.value)} style={{ padding: 8 }}>
                        <option value="">Choose a Whatnot shipping profile</option>
                        {whatnotProfiles.filter((profile) => profile.active).map((profile) => <option key={profile.id} value={profile.id}>{profile.name} ({profile.id})</option>)}
                      </select>
                    ) : (
                      <input type="text" inputMode="numeric" value={whatnotDimensionProfileId} onChange={(event) => setWhatnotDimensionProfileId(event.target.value)} placeholder="Shipping profile ID" style={{ padding: 8 }} />
                    )}
                  </label>
                  <small style={{ color: "#4b5563" }}>The token is sent only to the server for verification and encrypted storage, tested with a read-only check first. The personal access token should include the Seller API permissions you use (read:orders, read:inventory, write:inventory, and read:shows for Show Prep). Whatnot listings remain drafts and are never added to a show automatically.</small>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <button type="button" disabled={isBusy || !whatnotToken} onClick={() => handleConnect("whatnot")}>
                      {busy.whatnot === "connecting" ? "Testing…" : "Save key and test"}
                    </button>
                    <button type="button" disabled={isBusy} onClick={() => setKeyFormOpen((prev) => ({ ...prev, whatnot: false }))}>Cancel</button>
                  </div>
                    </>
                  )}
                  {row.status === "connected" && (
                    <div style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) auto", gap: 8, alignItems: "end", marginTop: 4 }}>
                      <label style={{ display: "grid", gap: 4, fontSize: 12 }}>Inventory SKU to draft
                        <input type="text" value={whatnotDraftSku} onChange={(event) => setWhatnotDraftSku(event.target.value)} placeholder="Enter an existing Boss Listers SKU" style={{ padding: 8 }} />
                      </label>
                      <button type="button" disabled={isBusy || !whatnotDraftSku.trim()} onClick={handleCreateWhatnotDraft}>
                        {busy.whatnot === "creatingDraft" ? "Creating draft…" : "Create Whatnot draft"}
                      </button>
                    </div>
                  )}
                </div>
              )}
              {KEY_SITES.filter((site) => site.id === id).map((site) => keyFormOpen[id] && (
                <form
                  key={site.id}
                  onSubmit={(event) => { event.preventDefault(); handleSaveKey(id); }}
                  style={{ display: "grid", gap: 8, margin: "8px 0 12px" }}
                >
                  {site.fields.map((field) => (
                    <label key={field.key} style={{ display: "grid", gap: 4, fontSize: 12 }}>
                      {field.label}{field.required ? "" : " (optional)"}
                      <input
                        type={field.secret ? "password" : "text"}
                        autoComplete="off"
                        value={keyValues[id]?.[field.key] || ""}
                        onChange={(event) => setKeyValues((prev) => ({ ...prev, [id]: { ...prev[id], [field.key]: event.target.value } }))}
                        placeholder="Paste here"
                        style={{ padding: 8 }}
                      />
                      <small style={{ color: "#6b7280" }}>{field.hint}</small>
                    </label>
                  ))}
                  <small style={{ color: "#4b5563" }}>{site.storageText} The key is tested with a read-only check first — if the site says no, nothing is saved.</small>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <button type="submit" disabled={isBusy}>
                      {busy[id] === "savingKey" ? "Testing…" : "Save key and test"}
                    </button>
                    <button type="button" disabled={isBusy} onClick={() => setKeyFormOpen((prev) => ({ ...prev, [id]: false }))}>Cancel</button>
                  </div>
                </form>
              ))}
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {actionKindForRow(id) === "add_key" && id !== "whatnot" && (
                  <button type="button" disabled={isBusy} onClick={() => setKeyFormOpen((prev) => ({ ...prev, [id]: !prev[id] }))}>
                    {busy[id] === "savingKey" ? "Testing…" : keyFormOpen[id] ? "Hide key form" : "Add key"}
                  </button>
                )}
                {actionKindForRow(id) === "reconnect" && row.canConnect && (
                  <button type="button" disabled={isBusy} onClick={() => handleConnect(id)}>
                    {busy[id] === "connecting" ? "Connecting…" : "Reconnect"}
                  </button>
                )}
                {actionKindForRow(id) === "reconnect" && !["etsy", "amazon", "tiktok-shop"].includes(id) && (
                  <Link className="nav-link" href={`/key-station?site=${encodeURIComponent(id)}&mode=reconnect`}>Open in Key Station</Link>
                )}
                {id === "whatnot" && (
                  <>
                    <button type="button" disabled={isBusy} onClick={() => setKeyFormOpen((prev) => ({ ...prev, whatnot: !prev.whatnot }))}>
                      {busy.whatnot === "connecting" ? "Testing…" : keyFormOpen.whatnot ? "Hide key form" : "Add key"}
                    </button>
                    {row.status === "connected" && (
                      <button type="button" disabled={isBusy} onClick={handleSaveWhatnotSettings}>
                        {busy.whatnot === "saving" ? "Saving…" : "Save draft defaults"}
                      </button>
                    )}
                  </>
                )}
                {row.canDisconnect && (
                  <button type="button" disabled={isBusy} onClick={() => handleDisconnect(id)}>
                    {busy[id] === "disconnecting" ? "Disconnecting…" : "Disconnect"}
                  </button>
                )}
                <button type="button" disabled={isBusy} onClick={() => checkOne(id, { retest: true })} style={{ fontSize: 12 }}>
                  {busy[id] === "checking" ? "Checking…" : "Re-check"}
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* YouTube: one panel per connected channel, each its own vault slot. */}
      <section style={{ marginTop: 24 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
          <h2 style={{ margin: 0, fontSize: 18 }}>{YOUTUBE_LABEL} channels</h2>
          {youtubeSelectPending ? (
            <button type="button" onClick={() => setYoutubeSelectPending(false)} style={{ fontSize: 12, marginRight: 8 }}>Cancel</button>
          ) : null}
          <button type="button" disabled={youtubeLoading} onClick={() => handleConnect("social-youtube")}>
            {youtubeSelectPending ? "" : (youtubeLoading ? "Signing in…" : "Add another YouTube channel")}
          </button>
        </div>
        <p style={{ fontSize: 13, color: "#6b7280", marginBottom: 12 }}>
          Each connected channel is its own vault slot with its own refresh token, name, thumbnail and subscriber count. Cards go to the Cards channel, diecast to the Diecast channel — the channel-to-item mapping is editable when you post or build a video.
        </p>

        {youtubeSelectPending && (
          <div style={{ border: "1px solid #e5e7eb", borderRadius: 10, padding: 12, marginBottom: 12, background: "#f9fafb" }}>
            <p style={{ fontSize: 13, margin: "0 0 10px", fontWeight: 600 }}>Pick the YouTube channel to connect</p>
            {youtubePendingChannels.length === 0 ? (
              <p style={{ fontSize: 12, color: "#6b7280", margin: 0 }}>No channel was returned by Google. Sign in to a YouTube channel, then try again.</p>
            ) : (
              youtubePendingChannels.map((ch) => (
                <div key={ch.channelId} style={{ display: "flex", alignItems: "center", gap: 10, padding: "6px 0", borderBottom: "1px solid #e5e7eb" }}>
                  {ch.channelThumbnailUrl && <img src={ch.channelThumbnailUrl} alt="" style={{ width: 32, height: 32, borderRadius: 50 }} />}
                  <div style={{ flex: 1 }}>
                    <div style={{ fontWeight: 600 }}>{ch.channelTitle}</div>
                    <div style={{ fontSize: 11, color: "#6b7280" }}>{ch.channelSubscriberCount != null ? `${ch.channelSubscriberCount} subscribers` : "subscriber count n/a"}</div>
                  </div>
                  <button type="button" disabled={Boolean(youtubeRemoving === ch.channelId)} onClick={() => handleSelectYouTubeChannel(ch.channelId)}>
                    {youtubeRemoving === ch.channelId ? "Connecting…" : "Connect this channel"}
                  </button>
                </div>
              ))
            )}
          </div>
        )}

        {!youtubeSelectPending && youtubeChannels.length === 0 && !youtubeLoading && (
          <p style={{ fontSize: 13, color: "#6b7280", margin: 0 }}>No YouTube channels connected yet. Tap "Add another YouTube channel" to sign in to Google and pick a channel (brand accounts included).</p>
        )}

        {!youtubeSelectPending && youtubeChannels.length > 0 && (
          <div style={{ display: "grid", gap: 10 }}>
            {youtubeChannels.map((ch) => {
              const busy = youtubeRemoving === ch.channelId;
              const statusColor = ch.status === "connected" ? "#16a34a" : ch.status === "expired" ? "#dc2626" : "#b45309";
              return (
                <div key={ch.channelId} className="panel" style={{ padding: 12, display: "grid", gridTemplateColumns: "40px 1fr auto auto 70px", gap: 10, alignItems: "center", border: "1px solid #e5e7eb", borderRadius: 10 }}>
                  {ch.channelThumbnailUrl && <img src={ch.channelThumbnailUrl} alt="" style={{ width: 40, height: 40, borderRadius: 50 }} />}
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 14 }}>{ch.channelTitle || "Untitled channel"}</div>
                    <div style={{ fontSize: 11, color: "#6b7280" }}>{ch.channelSubscriberCount != null ? `${Number(ch.channelSubscriberCount).toLocaleString()} subscribers` : ""}</div>
                  </div>
                  <span style={{ fontSize: 11, fontWeight: 700, color: statusColor, textTransform: "uppercase" }}>{ch.status}</span>
                  <div style={{ fontSize: 11, color: "#6b7280", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", maxWidth: 260 }}>
                    {ch.lastUploadAt ? `Last upload: ${new Date(ch.lastUploadAt).toLocaleDateString()}` : "Last upload: none recorded yet"}
                  </div>
                  <div style={{ display: "flex", gap: 6 }}>
                    <button type="button" disabled={busy || youtubeLoading} onClick={() => loadYouTubeChannels()} style={{ fontSize: 11, padding: "2px 8px" }}>{busy ? "Removing…" : "Re-check"}</button>
                    <button type="button" disabled={busy || youtubeLoading} onClick={() => handleRemoveYouTubeChannel(ch.channelId, ch.channelTitle)} style={{ fontSize: 11, padding: "2px 8px", color: "#dc2626" }}>{busy ? "Removing…" : "Remove"}</button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {!youtubeSelectPending && (
          <button type="button" disabled={youtubeLoading} onClick={() => handleConnect("social-youtube")} style={{ marginTop: 10 }}>
            {youtubeLoading ? "Signing in…" : "Add another YouTube channel"}
          </button>
        )}
      </section>
    </div>
  );
}
