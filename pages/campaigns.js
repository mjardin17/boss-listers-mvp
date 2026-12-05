"use client";

import { useEffect, useState } from "react";
import Head from "next/head";
import { authedFetch } from "../lib/clientAuth";
import TikTokPostSettings, { EMPTY_TIKTOK_SETTINGS } from "../components/TikTokPostSettings";

const CSS = `
.cm-root{min-height:100vh;background:#0c121c;color:#f1e9d6;font:15px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}
.cm-root *{box-sizing:border-box}
.cm-top{display:flex;align-items:baseline;justify-content:space-between;gap:16px;padding:20px 28px;border-bottom:1px solid #1f2a3b}
.cm-top h1{margin:0;font-size:20px;font-weight:650}
.cm-top p,.cm-sub{margin:0;color:#8e9db3;font-size:13px}
.cm-main{padding:24px 28px;display:grid;gap:18px;max-width:980px}
.cm-card{background:#151e2d;border:1px solid #1f2a3b;border-radius:12px;padding:16px;display:grid;gap:12px}
.cm-card h2{margin:0;font-size:16px}
.cm-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px}
.cm-field{display:grid;gap:6px}
.cm-field span{font-size:13px;color:#c9d2e0;font-weight:600}
.cm-field input,.cm-field select{width:100%;padding:9px 11px;border-radius:8px;border:1px solid #33425a;background:#0c121c;color:#f1e9d6;font:inherit}
.cm-check{display:flex;align-items:center;gap:8px;color:#f1e9d6}
.cm-check input{accent-color:#e0a84a;width:16px;height:16px}
.cm-btn{all:unset;cursor:pointer;padding:7px 12px;border-radius:8px;font-size:13px;font-weight:600}
.cm-btn.primary{background:#e0a84a;color:#1b1407}
.cm-btn.quiet{border:1px solid #33425a;color:#c9d2e0}
.cm-btn:disabled{opacity:.45;cursor:not-allowed}
.cm-btn:focus-visible,.cm-field input:focus-visible,.cm-field select:focus-visible{outline:2px solid #e0a84a;outline-offset:2px}
.cm-link{color:#e0a84a}
.cm-err{color:#e8917f;font-size:13px;margin:0}
.cm-row{display:grid;grid-template-columns:92px 1fr auto;gap:12px;padding:10px 0;border-bottom:1px solid #1f2a3b}
.cm-row:last-child{border-bottom:0}
.cm-pill{font-size:12px;padding:3px 9px;border-radius:999px;background:#182235;color:#c9d2e0;white-space:nowrap}
.cm-actions{display:flex;flex-wrap:wrap;gap:8px;align-items:end}
.cm-live{display:grid;grid-template-columns:1fr auto;gap:8px;align-items:end}
.cm-note{color:#8e9db3;font-size:13px;padding:10px 12px;border:1px dashed #33425a;border-radius:8px;margin:0}
@media (max-width:760px){.cm-top,.cm-main{padding:16px}.cm-row{grid-template-columns:1fr}.cm-live{grid-template-columns:1fr}}
`;

const PLATFORM_LABEL = { tiktok: "TikTok", reels: "Reels", shorts: "Shorts" };

function money(value) {
  const n = Number(value);
  return Number.isFinite(n) ? `$${n.toFixed(2)}` : "—";
}

export default function CampaignsPage() {
  const [filter, setFilter] = useState({ all: true, category: "", onlyNew: false, minPrice: "", maxPrice: "", neverAdvertised: false });
  const [days, setDays] = useState(14);
  const [limits, setLimits] = useState({ tiktok: 3, reels: 2, shorts: 2 });
  const [saved, setSaved] = useState([]);
  const [campaign, setCampaign] = useState(null);
  const [phrase, setPhrase] = useState("PUBLISH_LIVE");
  const [day, setDay] = useState("");
  const [typed, setTyped] = useState("");
  const [tiktok, setTiktok] = useState(EMPTY_TIKTOK_SETTINGS);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [feedReport, setFeedReport] = useState(null);

  function applyCampaign(next, confirmPhrase) {
    setCampaign(next);
    if (confirmPhrase) setPhrase(confirmPhrase);
    const first = next?.queue?.[0]?.day || "";
    setDay((current) => (next?.queue?.some((slot) => slot.day === current) ? current : first));
  }

  useEffect(() => {
    authedFetch("/api/campaigns")
      .then((r) => r.json())
      .then((j) => {
        if (!j.ok) return setError(j.error || "Could not load campaigns");
        setSaved(j.campaigns || []);
        if (j.confirmPhrase) setPhrase(j.confirmPhrase);
      })
      .catch(() => setError("Could not load campaigns"));
  }, []);

  async function openCampaign(id) {
    setBusy("load");
    setError("");
    try {
      const r = await authedFetch(`/api/campaigns/${id}`);
      const j = await r.json();
      if (!j.ok) return setError(j.error || "Could not open that campaign");
      applyCampaign(j.campaign, j.confirmPhrase);
    } catch {
      setError("Could not open that campaign");
    } finally {
      setBusy("");
    }
  }

  async function build(event) {
    event.preventDefault();
    setBusy("build");
    setError("");
    setNotice("");
    const body = {
      days: Number(days),
      limits: { tiktok: Number(limits.tiktok), reels: Number(limits.reels), shorts: Number(limits.shorts) },
      filter: filter.all
        ? { all: true }
        : {
          category: filter.category,
          onlyNew: filter.onlyNew,
          neverAdvertised: filter.neverAdvertised,
          minPrice: filter.minPrice === "" ? null : Number(filter.minPrice),
          maxPrice: filter.maxPrice === "" ? null : Number(filter.maxPrice),
        },
    };
    try {
      const r = await authedFetch("/api/campaigns", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const j = await r.json();
      if (!j.ok) return setError(j.error || "The campaign could not be built");
      applyCampaign(j.campaign, j.confirmPhrase);
      setNotice("Preview only. Nothing was posted.");
      setSaved((list) => [j.campaign, ...list.filter((item) => item.id !== j.campaign.id)]);
    } catch {
      setError("The campaign could not be built");
    } finally {
      setBusy("");
    }
  }

  async function act(action, extra) {
    if (!campaign) return;
    setBusy(action);
    setError("");
    try {
      const r = await authedFetch(`/api/campaigns/${campaign.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, day, ...extra }),
      });
      const j = await r.json();
      if (!j.ok) return setError(j.error || "That step did not finish");
      if (j.campaign) applyCampaign(j.campaign);
      if (action === "prepare") setNotice(j.prepare?.name ? `Made ${j.prepare.name}. Nothing was posted.` : "Nothing was posted.");
      else if (action === "approve") setNotice(`Approved ${j.approved} post${j.approved === 1 ? "" : "s"}. Nothing was posted.`);
      else if (j.live) setNotice(j.posted ? `Posted ${j.posted}.` : "Nothing new was posted.");
      else setNotice("Preview only. Nothing was posted.");
    } catch {
      setError("The request did not reach the server.");
    } finally {
      setBusy("");
      setTyped("");
    }
  }

  async function loadFeed(which) {
    setFeedReport(null);
    setError("");
    try {
      const r = await authedFetch(`/api/feeds/${which}?report=1`);
      const j = await r.json();
      if (!j.ok) return setError(j.error || "The feed could not be built");
      setFeedReport({ which, included: j.included, skipped: j.skipped || [], omittedInactive: j.omittedInactive });
    } catch {
      setError("The feed could not be built");
    }
  }

  const slots = campaign ? campaign.queue.filter((slot) => slot.day === day) : [];
  const daysInQueue = campaign ? [...new Set(campaign.queue.map((slot) => slot.day))] : [];
  const approvedToday = slots.some((slot) => slot.status === "approved");
  const needsTikTok = slots.some((slot) => slot.platform === "tiktok");

  return (
    <>
      <Head><title>Campaigns</title></Head>
      <main className="cm-root">
        <style dangerouslySetInnerHTML={{ __html: CSS }} />
        <header className="cm-top">
          <h1>Campaigns</h1>
          <p><a className="cm-link" href="/storefronts">Storefronts</a></p>
        </header>
        <div className="cm-main">
          <form className="cm-card" onSubmit={build}>
            <h2>Build a preview</h2>
            <p className="cm-note">Pick items, then review captions and creatives. Building, approving, and previewing post nothing.</p>
            <label className="cm-check">
              <input type="checkbox" checked={filter.all} onChange={(e) => setFilter({ ...filter, all: e.target.checked })} />
              Whole inventory
            </label>
            <div className="cm-grid">
              <label className="cm-field"><span>Category</span><input value={filter.category} disabled={filter.all} onChange={(e) => setFilter({ ...filter, category: e.target.value })} /></label>
              <label className="cm-field"><span>Min price</span><input inputMode="decimal" value={filter.minPrice} disabled={filter.all} onChange={(e) => setFilter({ ...filter, minPrice: e.target.value })} /></label>
              <label className="cm-field"><span>Max price</span><input inputMode="decimal" value={filter.maxPrice} disabled={filter.all} onChange={(e) => setFilter({ ...filter, maxPrice: e.target.value })} /></label>
              <label className="cm-field"><span>Days to schedule</span><input inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} /></label>
            </div>
            <div className="cm-grid">
              {["tiktok", "reels", "shorts"].map((platform) => (
                <label key={platform} className="cm-field">
                  <span>{PLATFORM_LABEL[platform]} per day</span>
                  <input inputMode="numeric" value={limits[platform]} onChange={(e) => setLimits({ ...limits, [platform]: e.target.value })} />
                </label>
              ))}
            </div>
            <label className="cm-check">
              <input type="checkbox" checked={filter.onlyNew} disabled={filter.all} onChange={(e) => setFilter({ ...filter, onlyNew: e.target.checked })} />
              New only
            </label>
            <label className="cm-check">
              <input type="checkbox" checked={filter.neverAdvertised} disabled={filter.all} onChange={(e) => setFilter({ ...filter, neverAdvertised: e.target.checked })} />
              Never advertised
            </label>
            <div className="cm-actions">
              <button className="cm-btn primary" type="submit" disabled={busy === "build"}>{busy === "build" ? "Building…" : "Build preview"}</button>
              {saved.length > 0 && (
                <label className="cm-field">
                  <span>Saved previews</span>
                  <select value={campaign?.id || ""} onChange={(e) => e.target.value && openCampaign(e.target.value)}>
                    <option value="">Choose</option>
                    {saved.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.status}</option>)}
                  </select>
                </label>
              )}
            </div>
          </form>

          {error ? <p className="cm-err" role="alert">{error}</p> : null}
          {notice ? <p className="cm-sub" role="status">{notice}</p> : null}

          {campaign && (
            <section className="cm-card" aria-labelledby="cm-plan">
              <h2 id="cm-plan">{campaign.name}</h2>
              <p className="cm-sub">
                {campaign.summary.considered} considered · {campaign.summary.scheduledItems} scheduled · {campaign.summary.waiting} waiting · {campaign.summary.skipped} captions skipped
              </p>
              <p className="cm-sub">
                Creatives: {campaign.summary.byCreative.commercial} commercial · {campaign.summary.byCreative.reel} card reel · {campaign.summary.byCreative.photo} photo · {campaign.summary.byCreative.none} none.
                {" "}{campaign.pipelineAvailable ? "The commercial maker is on this computer." : "The commercial maker is not on this computer, so cards use the reel and everything else uses the photo."}
              </p>
              <label className="cm-field">
                <span>Day</span>
                <select value={day} onChange={(e) => setDay(e.target.value)}>
                  {daysInQueue.map((value) => <option key={value} value={value}>{value}</option>)}
                </select>
              </label>
              {slots.map((slot) => {
                const item = campaign.items[slot.sku];
                return (
                  <article key={slot.id} className="cm-row">
                    <div>
                      <div>{PLATFORM_LABEL[slot.platform]}</div>
                      <div className="cm-sub">{slot.status}</div>
                    </div>
                    <div>
                      <strong>{item?.title || slot.sku}</strong>
                      <div className="cm-sub">{money(item?.price)} · {item?.creative?.kind || "none"} · {item?.creative?.reason}</div>
                      <div className="cm-sub">{item?.captions?.[slot.platform]?.caption}</div>
                      {slot.lastResult?.note ? <div className="cm-sub">{slot.lastResult.note}</div> : null}
                      {slot.lastResult?.error ? <div className="cm-err">{slot.lastResult.error}</div> : null}
                    </div>
                    <div>
                      {item?.creative?.kind === "commercial" && !item.creative.ready ? (
                        <button className="cm-btn quiet" type="button" disabled={busy === "prepare"} onClick={() => act("prepare", { sku: slot.sku })}>Make commercial</button>
                      ) : <span className="cm-pill">{item?.creative?.kind || "none"}</span>}
                    </div>
                  </article>
                );
              })}
              {needsTikTok ? <TikTokPostSettings value={tiktok} onChange={setTiktok} onCreator={() => {}} /> : null}
              <div className="cm-actions">
                <button className="cm-btn quiet" type="button" disabled={!day || busy === "approve"} onClick={() => act("approve")}>Approve this day</button>
                <button className="cm-btn quiet" type="button" disabled={!day || busy === "publish"} onClick={() => act("publish")}>Preview send</button>
              </div>
              <div className="cm-live">
                <label className="cm-field">
                  <span>Type {phrase} to post this approved day</span>
                  <input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
                </label>
                <button className="cm-btn primary" type="button" disabled={!approvedToday || typed !== phrase || busy === "publish"} onClick={() => act("publish", { confirm: phrase, tiktok })}>Post live</button>
              </div>
            </section>
          )}

          <section className="cm-card">
            <h2>Catalog feeds</h2>
            <p className="cm-note">Meta reads /api/feeds/meta. Google Merchant Center reads /api/feeds/google. Both use live inventory. Give either URL a ?token= value of CATALOG_FEED_TOKEN from the server. The token is not shown here.</p>
            <div className="cm-actions">
              <button className="cm-btn quiet" type="button" onClick={() => loadFeed("meta")}>Preview Meta feed</button>
              <button className="cm-btn quiet" type="button" onClick={() => loadFeed("google")}>Preview Google feed</button>
            </div>
            {feedReport && (
              <p className="cm-sub" role="status">
                {feedReport.which} feed: {feedReport.included} items, {feedReport.skipped.length} skipped, {feedReport.omittedInactive} inactive omitted.
                {feedReport.skipped.slice(0, 5).map((row) => ` ${row.sku}: ${row.why}.`)}
              </p>
            )}
          </section>
        </div>
      </main>
    </>
  );
}
