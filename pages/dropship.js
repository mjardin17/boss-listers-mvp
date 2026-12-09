"use client";

import { useEffect, useState } from "react";
import Head from "next/head";
import { authedFetch, requireSession } from "../lib/clientAuth";

// Outpost Dropship. Report, draft, and watch. Nothing on this page lists a
// product, sets a sell price, or places a supplier order.
const CSS = `
.od-root{min-height:100vh;background:#0c121c;color:#f1e9d6;font:15px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;font-variant-numeric:tabular-nums}
.od-root *{box-sizing:border-box}
.od-top{display:flex;justify-content:space-between;gap:16px;padding:20px 28px;border-bottom:1px solid #1f2a3b;flex-wrap:wrap}
.od-top h1{margin:0;font-size:20px;font-weight:650}
.od-top p{margin:4px 0 0;color:#8e9db3;font-size:13px}
.od-link{color:#e0a84a;font-size:13px}
.od-main{padding:22px 28px;display:grid;gap:18px;max-width:1100px}
.od-card{padding:14px;border:1px solid #1f2a3b;border-radius:12px;background:#111927;display:grid;gap:10px}
.od-card h2{margin:0;font-size:16px}
.od-note,.od-warn,.od-err{margin:0;font-size:13px}
.od-note{color:#8e9db3}.od-warn{color:#e0a84a}.od-err{color:#e8917f}
.od-row{display:flex;flex-wrap:wrap;gap:10px;align-items:end}
.od-f{display:grid;gap:5px;font-size:12px;color:#8e9db3;font-weight:600;flex:1;min-width:220px}
.od-f input,.od-f textarea{padding:8px 10px;border-radius:8px;border:1px solid #33425a;background:#0c121c;color:#f1e9d6;font:inherit;font-weight:400;width:100%}
.od-btn{all:unset;cursor:pointer;padding:8px 13px;border-radius:8px;font-size:13px;font-weight:600}
.od-btn.primary{background:#e0a84a;color:#1b1407}
.od-btn.quiet{border:1px solid #33425a;color:#c9d2e0}
.od-btn:disabled{opacity:.45;cursor:not-allowed}
.od-src{display:flex;flex-wrap:wrap;gap:8px}
.od-src span{padding:4px 8px;border-radius:999px;border:1px solid #33425a;color:#8e9db3;font-size:12px}
.od-src span.ok{border-color:#3d7a52;color:#8fd1a3}
.od-src span.no{border-color:#8a4a3f;color:#e8917f}
.od-src span.wait{border-color:#8a7340;color:#e0a84a}
table{width:100%;border-collapse:collapse;font-size:13px}
th,td{text-align:left;padding:8px 6px;border-bottom:1px solid #1f2a3b;vertical-align:top}
th{color:#8e9db3;font-weight:600}
.od-break{margin:0;color:#c9d2e0;font-size:12px}
a{color:#e0a84a}
@media (max-width:760px){.od-main,.od-top{padding-left:16px;padding-right:16px}}
`;

const money = (n) => (n === null || n === undefined || n === "" || !Number.isFinite(Number(n)) ? "" : `$${Number(n).toFixed(2)}`);
const text = (v) => (v === null || v === undefined ? "" : String(v));

function refOf(row) {
  if (row.url) return row.url;
  const prefix = { AliExpress: "ali", Amazon: "amazon", Walmart: "walmart", eBay: "ebay", "TikTok Shop": "tiktok" }[row.supplier];
  return row.id && prefix ? `${prefix}:${row.id}` : "";
}

export default function DropshipPage() {
  const [ready, setReady] = useState(false);
  const [query, setQuery] = useState("");
  const [report, setReport] = useState(null);
  const [finding, setFinding] = useState(false);
  const [lines, setLines] = useState("");
  const [imported, setImported] = useState(null);
  const [importing, setImporting] = useState(false);
  const [events, setEvents] = useState(null);
  const [flags, setFlags] = useState(null);
  const [checking, setChecking] = useState(false);
  const [orderId, setOrderId] = useState("");
  const [tracking, setTracking] = useState("");
  const [carrier, setCarrier] = useState("");
  const [orderNote, setOrderNote] = useState(null);
  const [rows, setRows] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!requireSession()) return;
    setReady(true);
    authedFetch("/api/dropship/dashboard").then((r) => r.json()).then((j) => { if (j.ok) setRows(j); }).catch(() => {});
    authedFetch("/api/dropship/monitor").then((r) => r.json()).then((j) => { if (j.ok) setEvents(j); }).catch(() => {});
  }, []);

  async function runFind(event) {
    event.preventDefault();
    setFinding(true); setError("");
    try {
      const r = await authedFetch("/api/dropship/find", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query }) });
      const j = await r.json();
      if (!r.ok || !j.ok) throw new Error(j.error || "The finder could not run");
      setReport(j);
    } catch (err) { setError(err.message); } finally { setFinding(false); }
  }

  async function saveDraft(ref) {
    setImporting(true); setError("");
    try {
      const r = await authedFetch("/api/dropship/import", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ lines: ref }) });
      const j = await r.json();
      setImported(j);
      if (!j.ok && !(j.results || []).some((row) => row.ok)) throw new Error((j.results && j.results[0] && j.results[0].error) || j.error || "The draft was not saved");
    } catch (err) { setError(err.message); } finally { setImporting(false); }
  }

  async function runImport(event) {
    event.preventDefault();
    await saveDraft(lines);
  }

  async function runCheck() {
    setChecking(true); setError("");
    try {
      const r = await authedFetch("/api/dropship/monitor", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) });
      const j = await r.json();
      if (!r.ok || j.ok === false) throw new Error(j.error || "The check could not run");
      setFlags(j);
    } catch (err) { setError(err.message); } finally { setChecking(false); }
  }

  async function runOrder(event) {
    event.preventDefault();
    setError("");
    const body = { orderId };
    if (tracking.trim()) { body.trackingNumber = tracking; body.carrier = carrier; }
    try {
      const r = await authedFetch("/api/dropship/orders", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const j = await r.json();
      setOrderNote(j);
      if (!r.ok && j.ok === false && !j.migrationRequired) throw new Error(j.error || "That order could not be prepared");
    } catch (err) { setError(err.message); }
  }

  if (!ready) return null;
  const finds = (report && report.results) || [];

  return (
    <div className="od-root">
      <Head><title>Outpost Dropship</title></Head>
      <style>{CSS}</style>
      <header className="od-top">
        <div>
          <h1>Outpost Dropship</h1>
          <p>Find a product, save a draft, watch the supplier. The supplier ships. Nothing here goes live or gets ordered.</p>
        </div>
        <a className="od-link" href="/command">Command</a>
      </header>
      <main className="od-main">
        {error ? <p className="od-err">{error}</p> : null}

        <section className="od-card">
          <h2>1. Finder</h2>
          <p className="od-note">Top 10 is a report. A score of 70 or more can be saved as a draft. That does not happen on its own.</p>
          <form className="od-row" onSubmit={runFind}>
            <label className="od-f">Search
              <input value={query} onChange={(e) => setQuery(e.target.value)} />
            </label>
            <button className="od-btn primary" disabled={finding || query.trim().length < 2}>{finding ? "Searching..." : "Search"}</button>
          </form>
          {report ? (
            <>
              <div className="od-src">
                {report.sources.map((source) => (
                  <span key={source.source} className={source.status === "ok" ? "ok" : source.status === "not connected" ? "wait" : "no"} title={source.detail}>
                    {source.source}: {source.status}
                  </span>
                ))}
              </div>
              {finds.length ? finds.map((row) => (
                <article key={`${row.supplier}:${row.id || row.url || row.title}`} className="od-card">
                  <strong>{row.title}</strong>
                  <p className="od-note">{row.supplier}{row.url ? <> · <a href={row.url} target="_blank" rel="noreferrer">source</a></> : null} · score {row.score.total}/100</p>
                  <p className="od-break">Buy {money(row.buyPrice)} · sources {row.sources.join(", ") || ""}</p>
                  <ul>
                    {row.score.breakdown.map((part) => <li key={part.key}>{part.label}: {part.points}/{part.max} — {part.note}</li>)}
                  </ul>
                  {row.brandRisk ? <p className="od-warn">{row.brandRisk.level}. {row.brandRisk.reason}</p> : null}
                  {row.draftAllowed ? <button className="od-btn primary" disabled={importing} onClick={() => saveDraft(refOf(row))}>Create draft</button> : <p className="od-note">No draft action. A draft is offered at 70 or above, and only when the source can be opened again.</p>}
                </article>
              )) : <p className="od-note">No products came back from the sources that ran.</p>}
              {(report.skipped || []).length ? <p className="od-note">{report.skipped.length} result(s) were left out by the existing resale filters.</p> : null}
            </>
          ) : null}
        </section>

        <section className="od-card">
          <h2>2. Import</h2>
          <p className="od-note">One URL per line, or a prefixed id (ali:123, amazon:B0XXXXXXXX, walmart:123, ebay:123, tiktok:123). Saved as a draft with no sell price.</p>
          <form onSubmit={runImport} className="od-row">
            <label className="od-f">URLs or ids
              <textarea rows={5} value={lines} onChange={(e) => setLines(e.target.value)} />
            </label>
            <button className="od-btn primary" disabled={importing || !lines.trim()}>{importing ? "Saving..." : "Save drafts"}</button>
          </form>
          {(imported && imported.results || []).map((row, i) => (
            <p key={i} className={row.ok ? "od-note" : "od-err"}>{row.ok ? `${row.sku} · ${row.title} · draft · sell price not set` : row.error}{row.note ? ` ${row.note}` : ""}</p>
          ))}
        </section>

        <section className="od-card">
          <h2>3. Monitor</h2>
          <p className="od-note">Checks the supplier price and stock. A change is flagged and a new price is suggested. The live price is not changed.</p>
          <button className="od-btn quiet" disabled={checking} onClick={runCheck}>{checking ? "Checking..." : "Check supplier prices now"}</button>
          {flags && flags.migrationRequired ? <p className="od-warn">Migration not applied yet: {flags.migration}</p> : null}
          {(flags && flags.flags || []).map((flag) => (
            <p key={flag.sku} className={flag.flagged ? "od-warn" : "od-note"}>
              {flag.sku} {flag.title ? `· ${flag.title}` : ""} · {flag.reason || ""}
              {flag.observedPrice != null ? ` · supplier ${money(flag.observedPrice)}` : ""}
              {flag.observedStock ? ` · ${flag.observedStock}` : ""}
              {flag.suggestedPrice != null ? ` · suggested ${money(flag.suggestedPrice)} (not applied)` : ""}
            </p>
          ))}
          {(events && events.events || []).slice(0, 10).map((event, i) => (
            <p key={i} className="od-note">{event.product_sku} · {event.note || ""}{event.suggested_price != null ? ` · suggested ${money(event.suggested_price)}` : ""}</p>
          ))}
        </section>

        <section className="od-card">
          <h2>4. Orders</h2>
          <p className="od-note">A sale of a dropship item becomes a draft supplier order. Enter a tracking number to write it onto that order. Nothing is placed with the supplier.</p>
          <form className="od-row" onSubmit={runOrder}>
            <label className="od-f">Marketplace order id<input value={orderId} onChange={(e) => setOrderId(e.target.value)} /></label>
            <label className="od-f">Supplier tracking<input value={tracking} onChange={(e) => setTracking(e.target.value)} /></label>
            <label className="od-f">Carrier<input value={carrier} onChange={(e) => setCarrier(e.target.value)} /></label>
            <button className="od-btn primary" disabled={!orderId.trim()}>{tracking.trim() ? "Save tracking" : "Create draft supplier order"}</button>
          </form>
          {orderNote ? <p className={orderNote.ok ? "od-note" : "od-warn"}>{orderNote.error || orderNote.reason || (orderNote.drafts ? `${orderNote.drafts.length} draft supplier order(s). Nothing was placed.` : orderNote.order ? `Tracking ${orderNote.order.tracking_number || ""} saved.` : "")}</p> : null}
        </section>

        <section className="od-card">
          <h2>5. All stores</h2>
          <p className="od-note">eBay, TikTok Shop, Facebook and Instagram (jardinsoutpost), and the Cloudflare shop at jardinsoutpost.pages.dev. A blank cell was not on the source.</p>
          {rows && rows.migrationRequired ? <p className="od-warn">Migration not applied yet: {rows.migration}</p> : null}
          <table>
            <thead>
              <tr><th>Product</th><th>Store</th><th>Supplier</th><th>Buy</th><th>Sell</th><th>Margin</th><th>Stock</th></tr>
            </thead>
            <tbody>
              {(rows && rows.rows || []).map((row, i) => (
                <tr key={`${row.sku}-${row.storeId}-${i}`}>
                  <td>{text(row.product)}</td>
                  <td>{text(row.store)}</td>
                  <td>{row.supplierUrl ? <a href={row.supplierUrl} target="_blank" rel="noreferrer">{text(row.supplier) || "supplier"}</a> : text(row.supplier)}</td>
                  <td>{money(row.buyPrice)}</td>
                  <td>{money(row.sellPrice)}</td>
                  <td>{row.margin == null ? "" : `${money(row.margin)}${row.marginPercent == null ? "" : ` (${row.marginPercent}%)`}`}</td>
                  <td>{text(row.stockState)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {rows && rows.rows && !rows.rows.length ? <p className="od-note">No dropship drafts yet.</p> : null}
        </section>
      </main>
    </div>
  );
}
