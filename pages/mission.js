"use client";

// pages/mission.js
// Plain, big-wording, one-screen Weekly Mission page.
// Shows the proposed weekly mission, each task with its real number and sample size,
// one big Approve button, and Decline. Nothing lists, posts, or uploads automatically.

import { useCallback, useEffect, useState } from "react";
import Head from "next/head";
import Link from "next/link";
import { authedFetch, getSession } from "../lib/clientAuth";

const CSS = `
.wm{min-height:100vh;min-height:100dvh;background:#0e1411;color:#f3f1ea;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;padding:clamp(20px,4vw,44px)}
.wm-wrap{max-width:860px;margin:0 auto;display:grid;gap:22px}
.wm-top{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}
.wm-eyebrow{font-size:13px;font-weight:800;letter-spacing:.16em;text-transform:uppercase;color:#f0b429;margin:0}
.wm-nav{display:flex;gap:14px;font-size:15px}
.wm-nav a{color:#c9d1cb;text-decoration:none;font-weight:600}
.wm-nav a:hover{color:#f3f1ea;text-decoration:underline}
.wm h1{font-size:clamp(2.2rem,6vw,4.2rem);line-height:.98;letter-spacing:-.035em;margin:0;font-weight:800}
.wm-sub{font-size:clamp(1.05rem,1.8vw,1.25rem);line-height:1.45;color:#cfd6d0;margin:0;max-width:60ch}
.wm-tasks{display:grid;gap:14px;margin:0;padding:0;list-style:none}
.wm-task{background:#16201b;border:1px solid #2a3a32;border-radius:18px;padding:clamp(18px,3vw,26px);display:grid;gap:10px}
.wm-task-head{display:flex;align-items:baseline;gap:14px;flex-wrap:wrap}
.wm-num{display:inline-flex;align-items:center;justify-content:center;width:36px;height:36px;border-radius:999px;background:#f0b429;color:#0e1411;font-weight:900;font-size:18px;flex:none}
.wm-task-title{font-size:clamp(1.35rem,2.8vw,1.85rem);font-weight:800;line-height:1.15;margin:0}
.wm-stat{display:flex;flex-wrap:wrap;gap:10px;align-items:center;font-size:15px;font-weight:700;color:#f0b429}
.wm-chip{background:#0e1411;border:1px solid #35473e;border-radius:999px;padding:5px 12px;color:#e7ece8;font-size:14px;font-weight:700}
.wm-why{font-size:16px;line-height:1.45;color:#cfd6d0;margin:0}
.wm-actions{display:grid;grid-template-columns:1fr auto;gap:14px;align-items:stretch}
.wm-approve{min-height:74px;border:0;border-radius:18px;background:#f0b429;color:#0e1411;font-size:clamp(1.5rem,3vw,2.1rem);font-weight:900;letter-spacing:-.02em;cursor:pointer;padding:16px 28px;transition:background .15s}
.wm-approve:hover:not(:disabled){background:#f7c95c}
.wm-approve:disabled{opacity:.55;cursor:default}
.wm-decline{min-height:74px;border:2px solid #3b4b43;border-radius:18px;background:transparent;color:#d6ddd7;font-size:18px;font-weight:700;cursor:pointer;padding:16px 24px}
.wm-decline:hover:not(:disabled){border-color:#f3f1ea;color:#f3f1ea}
.wm-decline:disabled{opacity:.45;cursor:default}
.wm-banner{border-radius:16px;padding:18px 20px;font-size:17px;line-height:1.45;font-weight:600}
.wm-banner-ok{background:#163124;border:1px solid #2e6e4f;color:#d7f5e5}
.wm-banner-warn{background:#2d2512;border:1px solid #755b1e;color:#f8e2a6}
.wm-banner-err{background:#341717;border:1px solid #7a2d2d;color:#ffd3d3}
.wm-links{display:flex;flex-wrap:wrap;gap:12px;margin-top:10px}
.wm-links a{color:#f0b429;font-weight:800;text-decoration:underline}
.wm-signin{background:#16201b;border:1px solid #2a3a32;border-radius:18px;padding:28px;display:grid;gap:14px}
.wm-signin a{display:inline-block;width:fit-content;background:#f0b429;color:#0e1411;text-decoration:none;font-weight:800;font-size:18px;padding:14px 24px;border-radius:14px}
@media (max-width:640px){.wm-actions{grid-template-columns:1fr}}
`;

function formatRealNumber(realNumber) {
  if (!realNumber || typeof realNumber !== "object") return "0";
  const val = typeof realNumber.value === "number" ? realNumber.value.toLocaleString() : String(realNumber.value ?? "0");
  return `${realNumber.label || "Number"}: ${val}`;
}

export default function MissionPage() {
  const [signedIn, setSignedIn] = useState(null);
  const [mission, setMission] = useState(null);
  const [record, setRecord] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const loadMission = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await authedFetch("/api/mission", {}, "/mission");
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok === false) {
        throw new Error(data.error || "Could not load this week's mission.");
      }
      setMission(data.mission || null);
      setRecord(data.record || null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load this week's mission.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const hasSession = Boolean(getSession()?.accessToken);
    setSignedIn(hasSession);
    if (hasSession) {
      void loadMission();
    } else {
      setLoading(false);
    }
  }, [loadMission]);

  async function decide(action) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const res = await authedFetch(
        "/api/mission",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action }),
        },
        "/mission"
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok === false) {
        throw new Error(data.error || "Could not save your decision.");
      }
      setMission(data.mission || mission);
      setRecord(data.record || null);
      setMessage(data.message || "");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save your decision.");
    } finally {
      setBusy(false);
    }
  }

  const status = record?.status || "pending";
  const boardSync = record?.boardSync || null;
  const drafts = record?.drafts || null;

  return (
    <main className="wm">
      <Head>
        <title>Weekly Mission · BossListers</title>
      </Head>
      <style dangerouslySetInnerHTML={{ __html: CSS }} />

      <div className="wm-wrap">
        <header className="wm-top">
          <p className="wm-eyebrow">
            Weekly Mission{mission?.weekStart ? ` · Week of ${mission.weekStart}` : ""}
          </p>
          <nav className="wm-nav" aria-label="Mission navigation">
            <Link href="/start">Start</Link>
            <Link href="/command">Command</Link>
            <Link href="/buddy-live">Buddy</Link>
          </nav>
        </header>

        {signedIn === false ? (
          <section className="wm-signin">
            <h1>This week&apos;s mission</h1>
            <p className="wm-sub">
              Sign in to see this week&apos;s mission built from your real sales, stock, and video numbers. Nothing lists or posts without your Approve.
            </p>
            <Link href="/login?redirect=%2Fmission">Sign in</Link>
          </section>
        ) : loading ? (
          <section>
            <h1>Loading this week&apos;s mission…</h1>
            <p className="wm-sub">Reading your real 7-day and 28-day sales, stock, and video results.</p>
          </section>
        ) : (
          <>
            {error && (
              <div role="alert" className="wm-banner wm-banner-err">
                {error}
              </div>
            )}

            {mission && (
              <>
                <section>
                  <h1>{mission.title}</h1>
                  <p className="wm-sub" style={{ marginTop: 12 }}>
                    {mission.summary}
                  </p>
                </section>

                {message && (
                  <div
                    role="status"
                    className={`wm-banner ${boardSync && !boardSync.synced ? "wm-banner-warn" : "wm-banner-ok"}`}
                  >
                    {message}
                  </div>
                )}

                {status === "approved" && boardSync && !boardSync.synced && !message && (
                  <div role="status" className="wm-banner wm-banner-warn">
                    Approved locally. {boardSync.note}
                  </div>
                )}

                {status === "approved" && boardSync?.synced && !message && (
                  <div role="status" className="wm-banner wm-banner-ok">
                    Approved and sent to the mission board. Drafts only — nothing was posted.
                  </div>
                )}

                {status === "declined" && !message && (
                  <div role="status" className="wm-banner wm-banner-warn">
                    Declined for this week. Nothing was sent and no drafts were created.
                  </div>
                )}

                {drafts && (drafts.loungeDrafts?.length > 0 || drafts.videoDrafts?.length > 0) && (
                  <div className="wm-banner wm-banner-ok">
                    Drafts ready (nothing posted): {drafts.loungeDrafts?.length || 0} listing draft
                    {(drafts.loungeDrafts?.length || 0) === 1 ? "" : "s"} in the Lounge ·{" "}
                    {drafts.videoDrafts?.length || 0} video draft
                    {(drafts.videoDrafts?.length || 0) === 1 ? "" : "s"} in Video Drafts.
                    <div className="wm-links">
                      <Link href="/inventory">Open Lounge drafts →</Link>
                      <Link href="/video-drafts">Open Video Drafts →</Link>
                    </div>
                  </div>
                )}

                <ol className="wm-tasks" aria-label="Mission tasks">
                  {(mission.tasks || []).map((task, idx) => (
                    <li key={task.id || idx} className="wm-task">
                      <div className="wm-task-head">
                        <span className="wm-num">{idx + 1}</span>
                        <h2 className="wm-task-title">{task.title}</h2>
                      </div>
                      <div className="wm-stat">
                        <span className="wm-chip">{formatRealNumber(task.realNumber)}</span>
                        <span className="wm-chip">Sample size: {task.sampleSize}</span>
                        {task.schedule?.dayName && (
                          <span className="wm-chip">
                            Slot: {task.schedule.dayName} {task.schedule.hourLabel || ""} ({task.schedule.scheduledDate})
                          </span>
                        )}
                      </div>
                      <p className="wm-why">{task.justification}</p>
                    </li>
                  ))}
                </ol>

                <section className="wm-actions" aria-label="Mission decision">
                  <button
                    type="button"
                    className="wm-approve"
                    disabled={busy || status === "approved"}
                    onClick={() => void decide("approve")}
                  >
                    {busy ? "Working…" : status === "approved" ? "Approved" : "Approve"}
                  </button>
                  <button
                    type="button"
                    className="wm-decline"
                    disabled={busy || status === "declined"}
                    onClick={() => void decide("decline")}
                  >
                    {status === "declined" ? "Declined" : "Decline"}
                  </button>
                </section>
              </>
            )}
          </>
        )}
      </div>
    </main>
  );
}
