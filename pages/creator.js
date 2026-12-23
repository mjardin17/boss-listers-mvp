"use client";
// pages/creator.js
// JOB-CREATOR-GAPS upgrade (b): the Creator page. Big buttons in plain
// words: Draft -> Pick destinations -> Approve -> See results. Plus the
// publish queue (Joshua's approval flag lives here), the keyword funnel
// per-post switches, and the analytics read-back. Nothing goes live without
// his approval flag on the exact item.

import { useCallback, useEffect, useState } from "react";
import Head from "next/head";
import Link from "next/link";
import { authedFetch } from "../lib/clientAuth";

const CSS = `
.cr{min-height:100vh;background:#0c121c;color:#f1e9d6;font:15px/1.45 system-ui,sans-serif;padding:24px}
.cr h1{font-size:26px;margin:0 0 4px}
.cr .sub{color:#8e9db3;font-size:13px;margin:0 0 20px}
.cr-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:14px;max-width:1100px;margin-bottom:8px}
.cr-btn{display:block;padding:22px 16px;border-radius:14px;background:#e0a84a;color:#1b1407;font-weight:800;font-size:17px;border:0;cursor:pointer;text-align:center}
.cr-btn small{display:block;font-weight:600;font-size:12px;color:#4a3a16;margin-top:6px}
.cr-btn.quiet{background:#1f2a3b;color:#f1e9d6}
.cr-btn.quiet small{color:#8e9db3}
.cr-btn:disabled{opacity:.5;cursor:not-allowed}
.cr-panel{background:#111927;border:1px solid #1f2a3b;border-radius:14px;padding:18px;max-width:1100px;margin-top:16px}
.cr-panel h2{font-size:17px;margin:0 0 10px}
.cr-panel p{margin:6px 0;font-size:13px;color:#c9d2e0}
.cr-small{font-size:12px;color:#8e9db3}
.cr-item{background:#0f1725;border:1px solid #22304a;border-radius:10px;padding:10px 12px;margin:8px 0;font-size:13px}
.cr-chip{display:inline-block;border-radius:999px;padding:2px 10px;font-size:11px;font-weight:700;margin-right:6px}
.cr-ready{background:#15321f;color:#8fd1a3}
.cr-package{background:#3a2c12;color:#e5c36a}
.cr-na{background:#2a2f3a;color:#8e9db3}
.cr-msg{color:#8fd1a3;font-size:14px}
.cr-err{color:#e8917f;font-size:14px}
.cr-input{background:#0f1725;border:1px solid #22304a;color:#f1e9d6;border-radius:8px;padding:8px 10px;font-size:14px}
.cr-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
`;

function modeClass(mode) {
  if (mode === "publish-ready") return "cr-chip cr-ready";
  if (mode === "package-only") return "cr-chip cr-package";
  return "cr-chip cr-na";
}

function modeText(mode) {
  if (mode === "publish-ready") return "can publish today";
  if (mode === "package-only") return "needs setup first";
  return "when it exists";
}

export default function CreatorPage() {
  const [routing, setRouting] = useState(null);
  const [queue, setQueue] = useState([]);
  const [funnel, setFunnel] = useState(null);
  const [analyticsRows, setAnalyticsRows] = useState(null);
  const [analyticsAt, setAnalyticsAt] = useState(null);
  const [funnelKeyword, setFunnelKeyword] = useState("");
  const [funnelPlatform, setFunnelPlatform] = useState("instagram");
  const [funnelPostId, setFunnelPostId] = useState("");
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  const load = useCallback(async () => {
    setErr("");
    try {
      const [r, q, f, a] = await Promise.allSettled([
        authedFetch("/api/creator-routing").then((res) => res.json()),
        authedFetch("/api/creator-publish-queue").then((res) => res.json()),
        authedFetch("/api/keyword-funnel").then((res) => res.json()),
        authedFetch("/api/creator-analytics").then((res) => res.json()),
      ]);
      if (r.status === "fulfilled" && r.value.ok) setRouting(r.value.routing);
      if (q.status === "fulfilled" && q.value.ok) setQueue(q.value.items || []);
      if (f.status === "fulfilled" && f.value.ok) {
        setFunnel(f.value);
        setFunnelKeyword(f.value.keyword || "");
      }
      if (a.status === "fulfilled" && a.value.ok) {
        setAnalyticsRows(a.value.rows || []);
        setAnalyticsAt(a.value.updatedAt);
      }
    } catch (e) {
      setErr(e.message || "Could not load");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function act(path, body, note) {
    setBusy(path + (body.action || ""));
    setMsg("");
    setErr("");
    try {
      const res = await authedFetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const j = await res.json();
      if (!res.ok || j.ok === false) throw new Error(j.error || "Could not do that");
      setMsg(j.note || note || "Done");
      void load();
    } catch (e) {
      setErr(e.message || "Could not do that");
    } finally {
      setBusy("");
    }
  }

  const byCategory = routing?.byCategory || {};
  const modeCounts = {};
  if (routing) {
    for (const cat of Object.values(byCategory)) {
      for (const s of cat.sites || []) {
        modeCounts[s.mode] = (modeCounts[s.mode] || 0) + 1;
      }
    }
  }

  return (
    <>
      <Head>
        <title>Creator | BossListers</title>
      </Head>
      <div className="cr">
        <h1>Creator</h1>
        <p className="sub">Make the video, pick where it goes, approve it, see what happened. Nothing goes live without your approval flag on the exact item.</p>

        <div className="cr-grid">
          <Link href="/video-drafts" style={{ textDecoration: "none" }}>
            <button className="cr-btn" style={{ width: "100%" }}>
              1. Draft
              <small>Video drafts, per-site variants, send to Shelfline</small>
            </button>
          </Link>
          <button
            className="cr-btn"
            disabled={!!busy}
            onClick={() => document.getElementById("destinations-panel")?.scrollIntoView({ behavior: "smooth" })}
          >
            2. Pick destinations
            <small>Where each kind of video goes — your defaults</small>
          </button>
          <button
            className="cr-btn"
            disabled={!!busy}
            onClick={() => document.getElementById("queue-panel")?.scrollIntoView({ behavior: "smooth" })}
          >
            3. Approve
            <small>Your flag on queue items — agents can never approve</small>
          </button>
          <button
            className="cr-btn"
            disabled={!!busy}
            onClick={() => document.getElementById("results-panel")?.scrollIntoView({ behavior: "smooth" })}
          >
            4. See results
            <small>Views, replies sent, what sold</small>
          </button>
        </div>

        {msg && <p className="cr-msg" role="status">{msg}</p>}
        {err && <p className="cr-err" role="alert">{err}</p>}

        {routing && (
          <div className="cr-panel" id="destinations-panel">
            <h2>Pick destinations (your routing defaults)</h2>
            <p className="cr-small">
              Publish-ready today: {modeCounts["publish-ready"] || 0} destination(s) · Needs setup: {modeCounts["package-only"] || 0} · When it exists: {modeCounts["not-available"] || 0}
            </p>
            {Object.values(byCategory).map((cat) => (
              <div className="cr-item" key={cat.category}>
                <b>{cat.category}</b> → {cat.channelGroup || cat.channel?.name || "no channel"}:{" "}
                {(cat.sites || []).map((s) => (
                  <span key={s.site} className={modeClass(s.mode)} title={s.needs || s.how}>
                    {s.label}: {modeText(s.mode)}
                  </span>
                ))}
                <p className="cr-small">
                  {(cat.sites || []).filter((s) => s.needs).length > 0 &&
                    `Needs first: ${(cat.sites || []).filter((s) => s.needs).map((s) => `${s.label} — ${s.needs}`).join(" · ")}`}
                </p>
              </div>
            ))}
            <p className="cr-small">
              Edit the defaults on the Video Drafts page (Destinations button on any draft). YouTube publishing runs through Shelfline after its own review; Instagram, Facebook, TikTok and Pinterest poster flows still ask for their own live confirm.
            </p>
          </div>
        )}

        <div className="cr-panel" id="queue-panel">
          <h2>Publish queue — your approval flag</h2>
          {queue.length === 0 && <p className="cr-small">Queue is empty. MCP agents can add drafts here; they never publish.</p>}
          {queue.map((item) => (
            <div className="cr-item" key={item.id}>
              <b>{item.title}</b> <span className="cr-small">({item.kind} · {item.sites.join(", ") || "no sites"} · {item.status}{item.scheduledFor ? ` · ${new Date(item.scheduledFor).toLocaleString()}` : ""})</span>
              <p className="cr-small">
                {item.approved
                  ? `Approved by ${item.approval?.by || "you"} at ${item.approval?.at ? new Date(item.approval.at).toLocaleString() : "—"}`
                  : "Not approved. Agents cannot approve — only you can."}
              </p>
              {item.results && item.results.length > 0 && (
                <p className="cr-small">{item.results.map((r) => `${r.site}: ${r.ok ? "sent" : r.queued ? "ready for poster flow" : r.reason}`).join(" · ")}</p>
              )}
              <div className="cr-row">
                {!item.approved && (
                  <button className="cr-btn quiet" disabled={!!busy} onClick={() => act("/api/creator-publish-queue", { action: "approve", itemId: item.id })}>
                    Approve this item
                  </button>
                )}
                {item.approved && (
                  <>
                    <button className="cr-btn quiet" disabled={!!busy} onClick={() => act("/api/creator-publish-queue", { action: "run", itemId: item.id })}>
                      Run now
                    </button>
                    <button className="cr-btn quiet" disabled={!!busy} onClick={() => act("/api/creator-publish-queue", { action: "unapprove", itemId: item.id })}>
                      Remove approval
                    </button>
                  </>
                )}
              </div>
            </div>
          ))}
          <p className="cr-small">YouTube goes to Shelfline (which publishes after its own review). Other sites are prepared for their poster flows, which still need saved tokens and their own live confirm.</p>
        </div>

        {funnel && (
          <div className="cr-panel" id="funnel-panel">
            <h2>Keyword funnel — replies to comments on your own posts</h2>
            <p className="cr-small">
              Keyword: <b>{funnel.keyword}</b> · Cap: {funnel.maxPerHour} replies/hour · Connections: Instagram {funnel.connections?.instagram ? "connected" : "not connected"} ·
              Facebook {funnel.connections?.facebook ? "connected" : "not connected"} · TikTok manual only (no comment API)
            </p>
            {funnel.rules?.map((r) => (
              <div className="cr-item" key={r.platform}>
                <b>{r.label}</b>
                <p className="cr-small">{r.summary}</p>
                <p className="cr-small">
                  Rules: <a href={r.publicReply.sourceUrl} target="_blank" rel="noreferrer">{r.publicReply.sourceUrl}</a>
                  {r.privateReply.sourceUrl !== r.publicReply.sourceUrl && (
                    <> · <a href={r.privateReply.sourceUrl} target="_blank" rel="noreferrer">{r.privateReply.sourceUrl}</a></>
                  )}
                </p>
              </div>
            ))}
            <div className="cr-row" style={{ marginTop: 10 }}>
              <input className="cr-input" value={funnelKeyword} onChange={(e) => setFunnelKeyword(e.target.value)} placeholder="keyword (e.g. LINK)" />
              <button className="cr-btn quiet" disabled={!!busy} onClick={() => act("/api/keyword-funnel", { action: "set-keyword", keyword: funnelKeyword })}>
                Save keyword
              </button>
            </div>
            <div className="cr-row" style={{ marginTop: 10 }}>
              <select className="cr-input" value={funnelPlatform} onChange={(e) => setFunnelPlatform(e.target.value)}>
                <option value="instagram">Instagram</option>
                <option value="facebook">Facebook</option>
              </select>
              <input className="cr-input" value={funnelPostId} onChange={(e) => setFunnelPostId(e.target.value)} placeholder="post id" />
              <button className="cr-btn quiet" disabled={!!busy || !funnelPostId} onClick={() => act("/api/keyword-funnel", { action: "enable-post", platform: funnelPlatform, postId: funnelPostId })}>
                Turn funnel ON for this post
              </button>
              <button className="cr-btn quiet" disabled={!!busy || !funnelPostId} onClick={() => act("/api/keyword-funnel", { action: "disable-post", platform: funnelPlatform, postId: funnelPostId })}>
                Turn OFF
              </button>
            </div>
            <p className="cr-small">ON posts: {Object.keys(funnel.enabledPosts || {}).length ? Object.keys(funnel.enabledPosts).join(", ") : "none"}</p>
            {funnel.replies?.length > 0 && (
              <div className="cr-item">
                <b>Replies sent (log)</b>
                {funnel.replies.slice(-8).reverse().map((r, i) => (
                  <p className="cr-small" key={`${r.commentId}-${i}`}>
                    {new Date(r.at).toLocaleString()} · {r.platform} · {r.mode} · to {r.author || "commenter"}: “{r.commentText}” → “{r.replyText.slice(0, 80)}…”
                  </p>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="cr-panel" id="results-panel">
          <h2>See results — views and replies across the sites</h2>
          <button className="cr-btn quiet" disabled={!!busy} onClick={() => act("/api/creator-analytics", { action: "run" })}>
            Run read-back now
          </button>
          <p className="cr-small">
            {analyticsAt ? `Last read-back: ${new Date(analyticsAt).toLocaleString()} · ${analyticsRows?.length || 0} rows.` : "No read-back yet."}
          </p>
          {(analyticsRows || []).slice(0, 12).map((r, i) => (
            <div className="cr-item" key={`${r.site}-${r.postId || r.draftId || i}-${i}`}>
              <b>{r.site}</b> <span className="cr-small">({r.source}{r.draftId ? ` · draft ${r.draftId}` : r.postId ? ` · ${r.postId}` : ""})</span>
              <p className="cr-small">
                {r.error
                  ? `No numbers: ${r.error}`
                  : `${r.views !== null ? `${r.views} views` : "views not counted"} · ${r.likes !== null ? `${r.likes} likes` : "likes n/a"} · ${r.comments !== null ? `${r.comments} comments` : "comments n/a"}`}
                {r.link && <> · <a href={r.link} target="_blank" rel="noreferrer">open</a></>}
              </p>
            </div>
          ))}
          <div className="cr-row" style={{ marginTop: 10 }}>
            <Link href="/video-scoreboard"><button className="cr-btn quiet">What sold from video</button></Link>
            <Link href="/demand-factory"><button className="cr-btn quiet">Money page</button></Link>
          </div>
        </div>
      </div>
      <style>{CSS}</style>
    </>
  );
}
