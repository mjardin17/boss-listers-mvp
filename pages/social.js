import Link from "next/link";
import { useRouter } from "next/router";
import { useCallback, useEffect, useState } from "react";
import { requireSession, authedFetch } from "../lib/clientAuth";

// Social connections dashboard: honest per-platform status for every
// platform in lib/socialMediaAuth.js, including Threads. Same rule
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
  const router = useRouter();
  const { connected, connect_error: failedPlatform, reason } = router.query;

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
        throw new Error(data.error || "Could not start the connect flow");
      }
      window.location.href = data.authUrl;
    } catch (err) {
      setConnectError((prev) => ({ ...prev, [platformId]: err.message }));
      setConnecting("");
    }
  }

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

      {error && <p style={{ color: "#dc2626" }}>{error}</p>}
      {typeof connected === "string" && (
        <p role="status" style={{ color: "#16a34a" }}>Connected {connected}.</p>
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
                  {p.status === "connected" && (
                    <>Connected{p.accountIdentifier ? ` as ${p.accountIdentifier}` : ""}.</>
                  )}
                  {p.status === "configured" && (
                    <>App credentials are set up, but no account is connected yet.</>
                  )}
                  {p.status === "not_configured" && (
                    <>App credentials for {p.label} are not set{p.envKeys && p.envKeys.length ? ` (${p.envKeys.join(" and ")})` : ""}.</>
                  )}
                </p>
                {p.note ? <p style={{ fontSize: 12, color: "#92400e" }}>{p.note}</p> : null}

                <button
                  type="button"
                  disabled={!p.configured || connecting === p.id}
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

      <PostPanel />
    </div>
  );
}

function PostPanel() {
  const [info, setInfo] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [commercial, setCommercial] = useState("");
  const [videoUrl, setVideoUrl] = useState("");
  const [chosen, setChosen] = useState(["instagram", "facebook"]);
  const [caption, setCaption] = useState("");
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState(null);
  const [boardId, setBoardId] = useState("");
  const [boards, setBoards] = useState([]);
  const [boardNote, setBoardNote] = useState("");
  const [profileId, setProfileId] = useState("");
  const [threadsKind, setThreadsKind] = useState("VIDEO");
  const [imageUrl, setImageUrl] = useState("");

  useEffect(() => {
    authedFetch("/api/social/post-video")
      .then((r) => r.json())
      .then((j) => {
        if (!j.ok) return setLoadError(j.error || "Could not load the posting form");
        setInfo(j);
        setCommercial(j.commercials[0]?.name || "");
      })
      .catch(() => setLoadError("Could not load the posting form"));
  }, []);

  const still = threadsKind === "TEXT" || threadsKind === "IMAGE";
  const platforms = still ? ["threads"] : chosen;
  const ready = !busy && platforms.length > 0 && (still || Boolean(commercial) || Boolean(videoUrl.trim()));

  function toggle(platform) {
    setChosen((cur) => (cur.includes(platform) ? cur.filter((p) => p !== platform) : [...cur, platform]));
    setReply(null);
  }

  async function loadBoards() {
    setBoardNote("");
    try {
      const res = await authedFetch("/api/social/pinterest-boards");
      const data = await res.json();
      setBoards(data.boards || []);
      setBoardNote(data.note || data.error || (data.boards && data.boards.length ? "" : "No boards came back"));
      if (data.boards && data.boards[0] && !boardId) setBoardId(data.boards[0].id);
    } catch {
      setBoardNote("Could not load boards");
    }
  }

  async function send(confirm) {
    setBusy(true);
    setReply(null);
    const body = {
      platforms,
      caption,
      confirm,
      threads: { kind: threadsKind, imageUrl },
      ...(platforms.includes("pinterest") ? { pinterest: { boardId } } : {}),
      ...(platforms.includes("snapchat") ? { snapchat: { profileId } } : {}),
    };
    if (!still) {
      if (videoUrl.trim()) body.videoUrl = videoUrl.trim();
      else body.commercial = commercial;
    }
    try {
      const res = await authedFetch("/api/social/post-video", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      setReply(await res.json());
    } catch {
      setReply({ ok: false, error: "The request did not reach the server." });
    } finally {
      setBusy(false);
      setTyped("");
    }
  }

  return (
    <section style={{ marginTop: 28 }}>
      <h2 className="section-heading">Post</h2>
      <p className="panel-sub">
        Preview sends nothing. A live post needs the confirmation phrase. Threads can also
        take text or a public image; every other platform here needs a video.
      </p>
      {loadError ? <p style={{ color: "#dc2626" }}>{loadError}</p> : null}
      {!info && !loadError ? <p className="panel-sub">Loading…</p> : null}
      {info ? (
        <div className="panel" style={{ padding: 14, display: "grid", gap: 12 }}>
          <label>
            Threads post type{" "}
            <select value={threadsKind} onChange={(e) => { setThreadsKind(e.target.value); setReply(null); }}>
              <option value="VIDEO">Video</option>
              <option value="IMAGE">Image</option>
              <option value="TEXT">Text</option>
            </select>
          </label>

          {!still ? (
            <>
              <label>
                Commercial{" "}
                <select value={commercial} onChange={(e) => setCommercial(e.target.value)}>
                  <option value="">None</option>
                  {(info.commercials || []).map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
                </select>
              </label>
              <label>
                Or a public https video address
                <input value={videoUrl} onChange={(e) => setVideoUrl(e.target.value)} style={{ display: "block", width: "100%" }} />
              </label>
              <fieldset>
                <legend>Send to</legend>
                {info.platforms.map((id) => (
                  <label key={id} style={{ display: "block" }}>
                    <input type="checkbox" checked={chosen.includes(id)} onChange={() => toggle(id)} /> {id}
                    {info.platformNotes && info.platformNotes[id] ? <span style={{ display: "block", fontSize: 12, color: "#92400e", marginLeft: 22 }}>{info.platformNotes[id]}</span> : null}
                  </label>
                ))}
              </fieldset>
            </>
          ) : (
            <p className="panel-sub">This {threadsKind === "TEXT" ? "text" : "image"} goes to Threads only.</p>
          )}

          {threadsKind === "IMAGE" ? (
            <label>
              Public https image address
              <input value={imageUrl} onChange={(e) => setImageUrl(e.target.value)} style={{ display: "block", width: "100%" }} />
            </label>
          ) : null}

          {(still ? false : chosen.includes("pinterest")) ? (
            <label>
              Pinterest board
              <span style={{ display: "flex", gap: 8 }}>
                <input value={boardId} onChange={(e) => setBoardId(e.target.value)} placeholder="Board id" />
                <button type="button" onClick={loadBoards}>Load my boards</button>
              </span>
              {boards.length ? (
                <select value={boardId} onChange={(e) => setBoardId(e.target.value)}>
                  {boards.map((b) => <option key={b.id} value={b.id}>{b.name} ({b.id})</option>)}
                </select>
              ) : null}
              {boardNote ? <span style={{ display: "block", fontSize: 12 }}>{boardNote}</span> : null}
            </label>
          ) : null}

          {(still ? false : chosen.includes("snapchat")) ? (
            <label>
              Snapchat Public Profile id
              <input value={profileId} onChange={(e) => setProfileId(e.target.value)} placeholder="UUID, or leave blank to use SNAPCHAT_PUBLIC_PROFILE_ID" style={{ display: "block", width: "100%" }} />
            </label>
          ) : null}

          <label>
            Caption
            <textarea rows={4} value={caption} onChange={(e) => setCaption(e.target.value)} style={{ display: "block", width: "100%" }} />
          </label>

          <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "end" }}>
            <button type="button" disabled={!ready} onClick={() => send(undefined)}>{busy ? "Working…" : "Preview (sends nothing)"}</button>
            <label>
              Type {info.confirmPhrase} to post for real
              <input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" style={{ display: "block" }} />
            </label>
            <button type="button" disabled={!ready || typed !== info.confirmPhrase} onClick={() => send(info.confirmPhrase)}>Post live</button>
          </div>

          {reply && !reply.ok ? <p style={{ color: "#dc2626" }}>{reply.error}</p> : null}
          {reply && reply.ok ? (
            <ul>
              <li>{reply.live ? "Live post attempted." : "Preview only. Nothing was posted."}</li>
              {Object.entries(reply.results || {}).map(([platform, result]) => (
                <li key={platform}>
                  <strong>{platform}:</strong>{" "}
                  {result.success
                    ? <>posted. {result.url ? <a href={result.url} target="_blank" rel="noreferrer">Open</a> : result.note || ""}</>
                    : result.dryRun
                      ? `ready. A live post would: ${(result.steps || []).map((s) => s.what).join(", then ")}.`
                      : result.error}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
