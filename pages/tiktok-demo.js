"use client";

import { useEffect, useState } from "react";
import { authedFetch, requireSession } from "../lib/clientAuth";
import TikTokPostSettings, { EMPTY_TIKTOK_SETTINGS, tiktokBlocker } from "../components/TikTokPostSettings";

// Guided page for recording the TikTok app-review demo. The video is fixed on
// purpose (a real card from Joshua's stock) so the wrong file can never be sent.
const DEMO_VIDEO = "card-oddish-lost-origin-001_showcase_9_16.mp4";
const DEMO_CAPTION = "Oddish from Lost Origin, real card from my stock. Listed on BossListers.";

const CSS = `
.td{min-height:100vh;background:#f6f1e7;color:#1d1a14;font:18px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;padding:28px 20px 80px}
.td-wrap{max-width:760px;margin:0 auto;display:grid;gap:22px}
.td h1{margin:0;font-size:30px}
.td-step{background:#fff;border:2px solid #1d1a14;border-radius:14px;padding:20px;display:grid;gap:12px}
.td-step h2{margin:0;font-size:22px}
.td-num{display:inline-block;background:#1d1a14;color:#fff;border-radius:50%;width:34px;height:34px;text-align:center;line-height:34px;margin-right:10px}
.td video{width:100%;max-width:300px;border-radius:10px;background:#000}
.td .sf-btn,.td-btn{font:inherit;font-weight:700;font-size:20px;padding:14px 22px;border-radius:12px;border:2px solid #1d1a14;background:#f2b134;color:#1d1a14;cursor:pointer}
.td .sf-btn:disabled,.td-btn:disabled{opacity:.4;cursor:not-allowed}
.td .sf-sub,.td-sub{color:#5a5447;font-size:16px;margin:0}
.td .sf-err,.td-err{color:#b3261e;font-weight:600;margin:0}
.td-ok{color:#1d6b3a;font-weight:700;margin:0}
.td input[type=text],.td textarea,.td select{font:inherit;padding:10px;border:2px solid #1d1a14;border-radius:8px;width:100%}
.td .sf-field{display:grid;gap:8px;border:0;padding:0;margin:0}
.td .sf-check{display:flex;gap:8px;align-items:center}
`;

export default function TikTokDemoPage() {
  const [info, setInfo] = useState(null);
  const [error, setError] = useState("");
  const [tiktok, setTiktok] = useState(EMPTY_TIKTOK_SETTINGS);
  const [creator, setCreator] = useState(null);
  const [seconds, setSeconds] = useState(0);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState(null);

  useEffect(() => {
    if (!requireSession()) return;
    authedFetch("/api/social/post-video")
      .then((r) => r.json())
      .then((j) => (j.ok ? setInfo(j) : setError(j.error || "Could not load the video list")))
      .catch(() => setError("Could not load the video list"));
  }, []);

  const hasVideo = Boolean(info && info.commercials.some((c) => c.name === DEMO_VIDEO));
  const problem = tiktokBlocker(tiktok, creator, seconds);
  const canSend = hasVideo && Boolean(creator) && !problem && !busy && info && typed === info.confirmPhrase;

  async function send() {
    setBusy(true);
    setReply(null);
    try {
      const r = await authedFetch("/api/social/post-video", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ platforms: ["tiktok"], commercial: DEMO_VIDEO, caption: DEMO_CAPTION, confirm: info.confirmPhrase, tiktok }),
      });
      setReply(await r.json());
    } catch {
      setReply({ ok: false, error: "The request did not reach the server." });
    } finally {
      setBusy(false);
    }
  }

  const result = reply && reply.ok ? Object.values(reply.results || {})[0] : null;

  return (
    <div className="td">
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      <div className="td-wrap">
        <h1>TikTok demo: 3 steps</h1>
        <p className="td-sub">Do the steps in order, top to bottom, without stopping the recording. The video is already chosen for you.</p>
        {error ? <p className="td-err">{error}</p> : null}

        <section className="td-step">
          <h2><span className="td-num">1</span>Connect TikTok</h2>
          <p className="td-sub">If it says not connected, press Connect TikTok and sign in. Stop and pause on the permission screen so everyone can read it, then press Authorize. When you land back on a page, open this page again.</p>
          <TikTokPostSettings value={tiktok} onChange={setTiktok} onCreator={setCreator} videoSeconds={seconds} />
        </section>

        <section className="td-step">
          <h2><span className="td-num">2</span>The video that will be sent</h2>
          {info && !hasVideo ? <p className="td-err">The demo video is missing from the app. Tell Claude.</p> : null}
          <video src={`/commercials/${DEMO_VIDEO}`} controls preload="metadata" onLoadedMetadata={(e) => setSeconds(e.currentTarget.duration || 0)} />
          <p className="td-sub">Caption: {DEMO_CAPTION}</p>
        </section>

        <section className="td-step">
          <h2><span className="td-num">3</span>Send it to TikTok</h2>
          {info ? (
            <>
              <label htmlFor="td-confirm" className="td-sub">Type {info.confirmPhrase} in the box, then press the button.</label>
              <input id="td-confirm" type="text" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
            </>
          ) : null}
          {problem ? <p className="td-err">{problem}</p> : null}
          <button className="td-btn" disabled={!canSend} onClick={send}>{busy ? "Sending…" : "Send to TikTok"}</button>
          <div role="status" aria-live="polite">
            {reply && !reply.ok ? <p className="td-err">{reply.error}</p> : null}
            {result && result.success ? <p className="td-ok">Sent to TikTok. Now open the TikTok app on your phone and show it in your drafts or inbox. {result.note || ""}</p> : null}
            {result && !result.success ? <p className="td-err">TikTok did not take it: {result.error}</p> : null}
          </div>
        </section>
      </div>
    </div>
  );
}
