import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { requireSession, authedFetch } from "../lib/clientAuth";
import { TENANT_OAUTH_CHANNELS } from "../lib/clientOAuthConnect";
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
//  - Social/content channels (Pinterest is the one this page surfaces —
//    the other 7 live at /social): lib/socialMediaAuth.js +
//    pages/api/social/{status,disconnect}.js + pages/api/oauth/..., tokens
//    encrypted in Supabase's social_media_credentials.
//
// Facebook Marketplace and Bonanza have no Connect button here on
// purpose: Facebook has no formal OAuth redirect flow in this app — its
// Page token is minted manually via Meta's Graph API Explorer and pasted
// into .env.local (see docs/CHANNEL_SETUP.md#facebook), there's no URL to
// send a click to. Its status below is a real live check, not a static
// claim. Bonanza's API has no OAuth at all either, only static developer
// keys pasted into .env.local.

const MARKETPLACE_IDS = ["ebay", "etsy", "amazon", "tiktok-shop", "shopify", "whatnot"];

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

const STATUS_META = {
  connected: { label: "Connected", color: "#16a34a" },
  needs_login: { label: "Needs login", color: "#d97706" },
  not_available: { label: "Not available", color: "#6b7280" },
  checking: { label: "Checking…", color: "#6b7280" },
  error: { label: "Error", color: "#dc2626" },
};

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

const BONANZA_ROW = {
  label: "Bonanza",
  status: "not_available",
  detail: "Bonanza's API has no OAuth — it authenticates with a developer ID, cert ID, and access token pasted directly into .env.local (no browser consent screen exists to build a Connect button around). Register at api.bonanza.com/accounts/new, then add BONANZA_DEV_ID, BONANZA_CERT_ID, and BONANZA_ACCESS_TOKEN.",
  canConnect: false,
  canDisconnect: false,
};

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

function toPinterestRow(p) {
  if (!p) return { label: "Pinterest", status: "error", detail: "Could not load status.", canConnect: true, canDisconnect: false };
  if (p.live?.status === "connected") {
    return { label: "Pinterest", status: "connected", detail: p.live.detail, canConnect: true, canDisconnect: true };
  }
  if (p.connected) {
    return { label: "Pinterest", status: "error", detail: p.live?.detail || "Connected, but the live check failed.", canConnect: true, canDisconnect: true };
  }
  return {
    label: "Pinterest",
    status: "needs_login",
    detail: p.configured ? "App credentials are set up, but no account is connected yet." : "PINTEREST_APP_ID / PINTEREST_APP_SECRET are not set in the server environment yet.",
    canConnect: p.configured,
    canDisconnect: false,
  };
}

export default function ConnectedAccountsPage() {
  const [rows, setRows] = useState({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState({});
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [whatnotToken, setWhatnotToken] = useState("");
  const [whatnotCategoryId, setWhatnotCategoryId] = useState("");
  const [whatnotDimensionProfileId, setWhatnotDimensionProfileId] = useState("");
  const [whatnotProfiles, setWhatnotProfiles] = useState([]);
  const [whatnotDraftSku, setWhatnotDraftSku] = useState("");

  const checkOne = useCallback(async (id) => {
    setBusy((prev) => ({ ...prev, [id]: "checking" }));
    try {
      if (id === "whatnot") {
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
      } else if (id === "facebook") {
        const res = await authedFetch("/api/channels/facebook/status?live=true");
        const data = await res.json();
        setRows((prev) => ({ ...prev, facebook: toFacebookRow(data) }));
      } else if (id === "bonanza") {
        setRows((prev) => ({ ...prev, bonanza: BONANZA_ROW }));
      } else {
        const res = await authedFetch(`/api/channels/${id}/status?live=true`);
        const data = await res.json();
        setRows((prev) => ({ ...prev, [id]: toMarketplaceRow(id, data) }));
      }
    } catch (err) {
      setRows((prev) => ({ ...prev, [id]: { label: LABELS[id], status: "error", detail: err.message, canConnect: true, canDisconnect: false } }));
    } finally {
      setBusy((prev) => ({ ...prev, [id]: null }));
    }
  }, []);

  const checkAll = useCallback(async () => {
    setLoading(true);
    setError("");
    await Promise.all([...MARKETPLACE_IDS, "facebook", "bonanza", "pinterest"].map(checkOne));
    setLoading(false);
  }, [checkOne]);

  useEffect(() => {
    if (!requireSession()) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("pinterest") === "connected") setNotice("Pinterest connected successfully. Pins will use the selected Trial or Standard API environment.");
    if (params.get("pinterest_error")) setError("Pinterest connection was not completed. Check the app scopes and redirect URI, then try Connect again.");
    checkAll();
  }, [checkAll]);

  async function handleConnect(id) {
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
      try {
        const res = await authedFetch("/api/channels/pinterest/connect");
        const data = await res.json();
        if (!data.ok || !data.authUrl) throw new Error(data.error || "Could not start the connect flow");
        window.location.href = data.authUrl;
      } catch (err) {
        setError(err.message);
        setBusy((prev) => ({ ...prev, pinterest: null }));
      }
      return;
    }
    TENANT_OAUTH_CHANNELS[id]?.connectFn();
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

  const orderedIds = [...MARKETPLACE_IDS, "facebook", "bonanza", "pinterest"];

  return (
    <div className="app-shell">
      <ReconnectBanner />
      <header className="topbar">
        <div>
          <p className="eyebrow">Boss Listers</p>
          <h1>Connected Accounts</h1>
        </div>
        <nav>
          <Link className="nav-link" href="/">Stager</Link>
          <Link className="nav-link" href="/setup-guide">Setup guide</Link>
          <Link className="nav-link" href="/channels">Channels (detail)</Link>
          <Link className="nav-link" href="/social">Social (detail)</Link>
        </nav>
      </header>

      <p className="panel-sub">
        Log in once per channel here. Tokens are stored encrypted and refreshed
        automatically before they expire — every feature (Omni-Lister, inventory
        sync, the phone PWA) reads the same connection from then on. Nothing on
        this page is ever shown Connected without a real live check against
        that platform, just now.
      </p>

      {error && <p role="alert" style={{ color: "#dc2626" }}>{error}</p>}
      {notice && <p role="status" style={{ color: "#166534" }}>{notice}</p>}

      <button type="button" onClick={checkAll} disabled={loading} style={{ marginBottom: 16 }}>
        {loading ? "Checking all…" : "Refresh all"}
      </button>

      <div className="platform-grid">
        {orderedIds.map((id) => {
          const row = rows[id] || { label: LABELS[id], status: "checking", detail: "Checking…", canConnect: false, canDisconnect: false };
          const isBusy = Boolean(busy[id]);
          return (
            <div key={id} className="panel" style={{ padding: 14 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <strong>{row.label}</strong>
                <StatusPill status={row.status} />
              </div>
              <p style={{ fontSize: 13, color: "#4b5563", minHeight: 40 }}>{row.detail}</p>
              {id === "whatnot" && (
                <div style={{ display: "grid", gap: 8, margin: "8px 0 12px" }}>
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
                  <small style={{ color: "#4b5563" }}>The token is sent only to the server for verification and encrypted storage. The personal access token should include the Seller API permissions you use (read:orders, read:inventory, write:inventory, and read:shows for Show Prep). Whatnot listings remain drafts and are never added to a show automatically.</small>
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
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {row.canConnect && id !== "whatnot" && (
                  <button type="button" disabled={isBusy} onClick={() => handleConnect(id)}>
                    {busy[id] === "connecting"
                      ? "Connecting…"
                      : row.status === "connected" ? "Reconnect" : "Connect"}
                  </button>
                )}
                {id === "whatnot" && (
                  <>
                    <button type="button" disabled={isBusy || !whatnotToken} onClick={() => handleConnect("whatnot")}>
                      {busy.whatnot === "connecting" ? "Connecting…" : row.status === "connected" ? "Reconnect Whatnot" : "Connect Whatnot"}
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
                <button type="button" disabled={isBusy} onClick={() => checkOne(id)} style={{ fontSize: 12 }}>
                  {busy[id] === "checking" ? "Checking…" : "Re-check"}
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
