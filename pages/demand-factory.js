"use client";
// pages/demand-factory.js
// Money page: one screen, big plain buttons. Ideas waiting for Approve,
// products live per channel, pins posted, clicks, sales, money in, and
// what to make next. Nothing lists or posts without Approve.

import { useCallback, useEffect, useState } from "react";
import Head from "next/head";
import { authedFetch } from "../lib/clientAuth";

const CSS = `
.df{min-height:100vh;background:#0c121c;color:#f1e9d6;font:15px/1.45 system-ui,sans-serif;padding:24px}
.df h1{font-size:24px;margin:0 0 4px}
.df .sub{color:#8e9db3;font-size:13px;margin:0 0 20px}
.df-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:14px;max-width:1100px}
.df-card{background:#111927;border:1px solid #1f2a3b;border-radius:14px;padding:18px}
.df-card b{font-size:28px;display:block}
.df-card span{color:#8e9db3;font-size:13px}
.df-btn{display:block;width:100%;margin:8px 0;padding:16px;border-radius:12px;background:#e0a84a;color:#1b1407;font-weight:700;font-size:16px;border:0;cursor:pointer;text-align:center}
.df-btn.quiet{background:#1f2a3b;color:#f1e9d6}
.df-btn:disabled{opacity:.5;cursor:not-allowed}
.df-msg{color:#8fd1a3;font-size:14px}
.df-err{color:#e8917f;font-size:14px}
.df-list{max-width:1100px;margin-top:20px;display:grid;gap:10px}
.df-item{background:#111927;border:1px solid #1f2a3b;border-radius:12px;padding:14px}
.df-item h3{margin:0 0 6px;font-size:15px}
.df-item p{margin:4px 0;font-size:13px;color:#c9d2e0}
.df-item a{color:#e0a84a}
.df-small{font-size:12px;color:#8e9db3}
`;

// Per-product pin + video stats, joined by tracked link in the API.
function statsLineFor(money, productId) {
  if (!money || !Array.isArray(money.productStats)) return null;
  const s = money.productStats.find((x) => String(x.productId) === String(productId));
  if (!s) return null;
  const parts = [];
  parts.push(`Pins: ${s.pins.posted}/${s.pins.total} posted${s.pins.clicks ? ` · ${s.pins.clicks} clicks` : ""}`);
  if (s.videos.statsCount > 0 && s.videos.views !== null) {
    parts.push(`Videos: ${Number(s.videos.views).toLocaleString()} views · ${s.videos.likes ?? 0} likes · ${s.videos.comments ?? 0} comments`);
  } else {
    parts.push("Videos: no stats yet");
  }
  parts.push(`Sales: ${s.sales}`);
  if (s.clickToSaleRate !== null && s.clickToSaleRate !== undefined) {
    parts.push(`${(Number(s.clickToSaleRate) * 100).toFixed(1)}% view-to-sale`);
  }
  return parts.join(" · ");
}

export default function DemandFactoryPage() {
  const [money, setMoney] = useState(null);
  const [ideas, setIdeas] = useState([]);
  const [products, setProducts] = useState([]);
  const [channels, setChannels] = useState(null);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  const load = useCallback(async () => {
    try {
      const [m, i, p, c] = await Promise.all([
        authedFetch("/api/demand-factory?view=money").then((r) => r.json()),
        authedFetch("/api/demand-factory?view=ideas").then((r) => r.json()),
        authedFetch("/api/demand-factory?view=products").then((r) => r.json()),
        authedFetch("/api/demand-factory?view=channels").then((r) => r.json()),
      ]);
      if (m.ok) setMoney(m.money);
      if (i.ok) setIdeas(i.ideas || []);
      if (p.ok) setProducts(p.products || []);
      if (c.ok) setChannels(c);
    } catch (e) { setErr(e.message || "Could not load"); }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function act(action, extra = {}) {
    setBusy(action); setMsg(""); setErr("");
    try {
      const r = await authedFetch("/api/demand-factory", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ...extra }) });
      const j = await r.json();
      if (!r.ok || !j.ok) throw new Error(j.error || "Could not do that");
      setMsg(j.note || "Done. Nothing lists or posts without Approve.");
      void load();
    } catch (e) { setErr(e.message || "Could not do that"); }
    finally { setBusy(""); }
  }

  return (
    <>
      <Head><title>Money page — Demand factory</title></Head>
      <style>{CSS}</style>
      <main className="df">
        <h1>Money page</h1>
        <p className="sub">Demand factory — real evidence only. Nothing lists or posts without your Approve.</p>
        {err && <p className="df-err">{err}</p>}
        {msg && <p className="df-msg">{msg}</p>}
        {money && (
          <div className="df-grid">
            <div className="df-card"><b>{money.ideasWaitingApprove}</b><span>Ideas waiting for Approve</span></div>
            <div className="df-card"><b>{money.productsLive}</b><span>Products live</span></div>
            <div className="df-card"><b>{money.pinsPosted}</b><span>Pins posted</span></div>
            <div className="df-card"><b>{money.clicks}</b><span>Clicks</span></div>
            <div className="df-card"><b>{money.sales}</b><span>Sales</span></div>
            <div className="df-card"><b>${Number(money.moneyIn).toFixed(2)}</b><span>Money in</span></div>
          </div>
        )}
        {money?.statsNote && <p className="df-small" role="status">{money.statsNote}</p>}
        <div style={{ maxWidth: 1100, marginTop: 18 }}>
          <button className="df-btn" disabled={!!busy} onClick={() => act("scan")}>1. Find ideas from real demand</button>
          <button className="df-btn" disabled={!!busy} onClick={() => act("make-printables", { count: 10 })}>2. Make 10 printable products</button>
          <button className="df-btn quiet" disabled={!!busy} onClick={() => act("make-pod")}>3. Make a print-on-demand draft</button>
          <p className="df-small">Etsy is optional (costs money to open) — never the default. Free channels: Jardins Outpost, Payhip, Printful store link.</p>
          {channels && (
            <div className="df-list">
              {channels.channels.map((c) => (
                <div className="df-item" key={c.id}>
                  <h3>{c.label} — {c.status.connected ? "connected" : "not connected"}</h3>
                  <p>{c.status.detail}</p>
                  {!c.status.connected && <p><a href={c.status.signinHubUrl}>Open the sign-in hub</a></p>}
                </div>
              ))}
              <div className="df-item">
                <h3>Pinterest — {channels.pinterest.connected ? "connected" : "not connected"}</h3>
                <p>{channels.pinterest.detail}</p>
                {!channels.pinterest.connected && <p><a href={channels.pinterest.signinHubUrl}>Open the sign-in hub</a></p>}
              </div>
            </div>
          )}
        </div>
        <div className="df-list">
          <h2 style={{ fontSize: 18 }}>Ideas waiting for Approve</h2>
          {ideas.length === 0 && <p className="df-small">No ideas yet. Tap “Find ideas from real demand”.</p>}
          {ideas.map((idea) => (
            <div className="df-item" key={idea.id}>
              <h3>{idea.title} — {idea.confidence}</h3>
              <p>{idea.why}</p>
              <p className="df-small">{(idea.sourceLinks || []).map((u, i) => <span key={i}><a href={u} target="_blank" rel="noreferrer">{u}</a> </span>)}</p>
              <button className="df-btn quiet" disabled={!!busy} onClick={() => act("approve", { kind: "ideas", id: idea.id })}>Approve idea</button>
            </div>
          ))}
        </div>
        <div className="df-list">
          <h2 style={{ fontSize: 18 }}>Products</h2>
          {products.length === 0 && <p className="df-small">No products yet. Tap “Make 10 printable products”.</p>}
          {products.map((p) => (
            <div className="df-item" key={p.id}>
              <h3>{p.title} — {p.status}</h3>
              <p>{p.description}</p>
              <p className="df-small">{p.pageCount ? `${p.pageCount} pages · ` : ""}{(p.tags || []).join(", ")}</p>
              {(() => { const line = statsLineFor(money, p.id); return line ? <p className="df-small">{line}</p> : null; })()}
              <button className="df-btn quiet" disabled={!!busy} onClick={() => act("approve", { kind: "products", id: p.id })}>Approve product</button>
              <button className="df-btn quiet" disabled={!!busy} onClick={() => act("make-listings", { productId: p.id })}>Make listing drafts</button>
              <button className="df-btn quiet" disabled={!!busy} onClick={() => act("make-pins", { productId: p.id })}>Make pin drafts</button>
              <button className="df-btn quiet" disabled={!!busy} onClick={() => act("make-promo", { productId: p.id })}>Make promo video draft</button>
            </div>
          ))}
        </div>
        {money && money.nextSeasonal && (
          <p className="df-small" style={{ marginTop: 16 }}>What to make next: {money.nextSeasonal.note} — {money.nextSeasonal.idea}</p>
        )}
        {money && <p className="df-small">{money.learn.note}</p>}
      </main>
    </>
  );
}
