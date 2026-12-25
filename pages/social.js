import Link from "next/link";
import { useRouter } from "next/router";
import { useCallback, useEffect, useRef, useState } from "react";
import { requireSession, authedFetch } from "../lib/clientAuth";
import WhereToPostTab from "../components/WhereToPostTab";

// Social connections dashboard: honest per-platform status for the 8
// platforms wired into lib/socialMediaAuth.js (Instagram, TikTok,
// YouTube, Facebook, Twitter, LinkedIn, Snapchat, Pinterest). Same rule
// as pages/channels.js — no platform is ever shown "Connected" unless a
// real stored OAuth token exists (see pages/api/social/status.js).
// Nothing here auto-posts or auto-submits anything; this page only shows
// status and lets the user manually kick off an OAuth connect
// (lib/channels/connector.js: "Nothing cross-posts automatically — user
// confirmation required.").

const CONNECT_REASON = {
  access_denied: "you cancelled on the platform's screen",
  csrf_failed: "the connect link expired. Try again",
  token_exchange_failed: "the platform did not hand over access. Check the app's redirect address and keys",
  session_invalid: "you are not signed in here",
};

const PINTEREST_REVIEW_URL = "https://developers.pinterest.com/apps/";
const pinterestFixHref = (value) => value === PINTEREST_REVIEW_URL || (typeof value === "string" && value.startsWith("/connected-accounts") && !value.startsWith("//")) ? value : null;

const STATUS_META = {
  connected: { label: "Connected", color: "#16a34a" },
  configured: { label: "Configured — not connected", color: "#d97706" },
  not_configured: { label: "Not configured", color: "#6b7280" },
};

function StatusPill({ status }) {
  const meta = STATUS_META[status] || STATUS_META.not_configured;
  return (
    <span style={{
      background: meta.color, color: "#fff", borderRadius: 999,
      padding: "2px 10px", fontSize: 12, fontWeight: 600, whiteSpace: "nowrap",
    }}>
      {meta.label}
    </span>
  );
}

export default function SocialConnectionsPage() {
  const [platforms, setPlatforms] = useState([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [connecting, setConnecting] = useState("");
  const [connectError, setConnectError] = useState({});
  const reconnectStarted = useRef(false);
  const router = useRouter();
  const { connected, connect_error: failedPlatform, reason } = router.query;

  // Two tabs: Connections, and the Where-to-post recommender/finder.
  // Deep linkable (?tab=where-to-post) so Buddy can hand off here.
  const [tab, setTab] = useState("connections");
  useEffect(() => {
    if (router.isReady && router.query.tab === "where-to-post") setTab("where-to-post");
  }, [router.isReady, router.query.tab]);

  const loadStatus = useCallback(async () => {
    setError("");
    try {
      const res = await authedFetch("/api/social/status");
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || "Failed to load status");
      setPlatforms(data.platforms);
    } catch (err) {
      setError(`Could not load social connection status: ${err.message}`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!requireSession()) return;
    loadStatus();
  }, [loadStatus]);

  // Kicks off OAuth for one platform. This has to be a click handler (not
  // a plain <a href>) because pages/api/oauth/authorize.js requires the
  // caller's session bearer token and returns JSON, not a redirect — the
  // browser can't attach that header via a normal navigation.
  async function startConnect(platformId) {
    setConnecting(platformId);
    setConnectError((prev) => ({ ...prev, [platformId]: "" }));
    try {
      const res = await authedFetch(`/api/oauth/authorize?platform=${encodeURIComponent(platformId)}`);
      const data = await res.json();
      if (!data.ok || !data.authUrl) {
        if (platformId === "pinterest") setPlatforms((prev) => prev.map((item) => item.id === platformId ? { ...item, reasonCode: data.reasonCode, detail: data.error || item.detail, fixUrl: data.fixUrl } : item));
        throw new Error(data.error || "Could not start the connect flow");
      }
      window.location.href = data.authUrl;
    } catch (err) {
      setConnectError((prev) => ({ ...prev, [platformId]: err.message }));
      setConnecting("");
    }
  }

  useEffect(() => {
    if (!router.isReady || !requireSession()) return;
    const target = typeof router.query.connect === "string" ? router.query.connect : "";
    const platform = platforms.find((item) => item.id === target);
    if (!platform || reconnectStarted.current) return;
    if (target === "pinterest" && platform.reasonCode === "trial") return;
    reconnectStarted.current = true;
    startConnect(target);
  }, [router.isReady, router.query.connect, platforms]);

  return (
    <div className="app-shell">
      <header className="topbar">
        <div>
          <p className="eyebrow">Boss Listers</p>
          <h1>Social Connections</h1>
        </div>
        <nav>
          <Link className="nav-link" href="/">Stager</Link>
          <Link className="nav-link" href="/channels">Channels</Link>
          <Link className="nav-link" href="/history">History</Link>
        </nav>
      </header>

      <div style={{ display: "flex", gap: 8, margin: "10px 0 4px" }}>
        <button
          type="button"
          onClick={() => setTab("connections")}
          style={{
            padding: "10px 16px", minHeight: 44, borderRadius: 10, cursor: "pointer", fontSize: 14, fontWeight: 700,
            border: tab === "connections" ? "2px solid #2563EB" : "1px solid #D1D5DB",
            background: tab === "connections" ? "#EFF6FF" : "#fff",
          }}
        >
          Connections
        </button>
        <button
          type="button"
          onClick={() => setTab("where-to-post")}
          style={{
            padding: "10px 16px", minHeight: 44, borderRadius: 10, cursor: "pointer", fontSize: 14, fontWeight: 700,
            border: tab === "where-to-post" ? "2px solid #2563EB" : "1px solid #D1D5DB",
            background: tab === "where-to-post" ? "#EFF6FF" : "#fff",
          }}
        >
          Where to post
        </button>
      </div>

      {tab === "where-to-post" ? (
        <WhereToPostTab />
      ) : (
      <>
      {error && <p style={{ color: "#dc2626" }}>{error}</p>}
      {typeof connected === "string" && (
        <p role="status" style={{ color: "#16a34a" }}>Connected, thanks — {connected} is ready.</p>
      )}
      {typeof failedPlatform === "string" && (
        <p role="alert" style={{ color: "#dc2626" }}>
          {failedPlatform} was not connected: {CONNECT_REASON[reason] || "the connect step failed. Try again"}.
        </p>
      )}

      <section>
        <h2 className="section-heading">Connect your social accounts</h2>
        <p className="panel-sub">
          Connect the accounts you want to post to. Each connect click opens that
          platform&apos;s own login/consent screen — nothing is posted or shared until
          you approve it there, and this page never posts anything on its own.
        </p>

        {loading ? (
          <p className="panel-sub">Loading connection status…</p>
        ) : (
          <div className="platform-grid">
            {platforms.map((p) => (
              <div key={p.id} className="panel" style={{ padding: 14 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                  <strong>{p.label}</strong>
                  <StatusPill status={p.status} />
                </div>

                <p style={{ fontSize: 13, color: "#4b5563", minHeight: 40 }}>
                  {p.detail && <>{p.detail} {pinterestFixHref(p.fixUrl) && <a href={pinterestFixHref(p.fixUrl)} target={p.fixUrl === PINTEREST_REVIEW_URL ? "_blank" : undefined} rel="noreferrer" style={{ textDecoration: "underline" }}>{p.fixUrl === PINTEREST_REVIEW_URL ? "Open Pinterest developer app" : "Open Pinterest sign-in"}</a>}</>}
                  {!p.detail && p.status === "connected" && (
                    <>Connected{p.accountIdentifier ? ` as ${p.accountIdentifier}` : ""}.</>
                  )}
                  {!p.detail && p.status === "configured" && (
                    <>App credentials are set up, but no account is connected yet.</>
                  )}
                  {!p.detail && p.status === "not_configured" && (
                    <>App credentials for {p.label} are not set in the environment yet.</>
                  )}
                </p>

                <button
                  type="button"
                  disabled={!p.configured || p.reasonCode === "trial" || connecting === p.id}
                  onClick={() => startConnect(p.id)}
                  title={!p.configured ? `${p.label} app credentials are not configured` : undefined}
                >
                  {connecting === p.id
                    ? "Connecting…"
                    : p.status === "connected"
                      ? "Reconnect"
                      : "Connect"}
                </button>

                {connectError[p.id] && (
                  <p style={{ fontSize: 12, marginTop: 6, color: "#dc2626" }}>{connectError[p.id]}</p>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
      </>
      )}
    </div>
  );
}
