"use client";

import { useEffect, useState } from "react";
import Head from "next/head";
import { authedFetch, requireSession } from "../lib/clientAuth";
import SasCheck from "../components/SasCheck";

// Product finder screen. Reads Amazon Best Sellers, Google Trends and AliExpress (free public pages), then works out eBay profit.
// "Make listing" saves an unlisted stock DRAFT. Nothing is posted, bought or listed from this page.
const CSS = `
.pf-root{min-height:100vh;background:#0c121c;color:#f1e9d6;font:15px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;font-variant-numeric:tabular-nums}
.pf-root *{box-sizing:border-box}
.pf-top{display:flex;align-items:baseline;justify-content:space-between;gap:16px;padding:20px 28px;border-bottom:1px solid #1f2a3b;flex-wrap:wrap}
.pf-top h1{margin:0;font-size:20px;font-weight:650}
.pf-top p{margin:0;color:#8e9db3;font-size:13px}
.pf-link{color:#e0a84a;font-size:13px}
.pf-main{padding:22px 28px;display:grid;gap:16px;max-width:980px}
.pf-form{display:grid;gap:12px;padding:14px;border:1px solid #1f2a3b;border-radius:12px;background:#111927}
.pf-cats{display:flex;flex-wrap:wrap;gap:8px}
.pf-cats label{display:flex;gap:6px;align-items:center;padding:6px 10px;border:1px solid #33425a;border-radius:8px;font-size:13px;cursor:pointer}
.pf-cats label.on{border-color:#e0a84a;color:#f1e9d6}
.pf-row{display:flex;flex-wrap:wrap;gap:12px;align-items:end}
.pf-f{display:grid;gap:5px;font-size:12px;color:#8e9db3;font-weight:600}
.pf-f input,.pf-f select{padding:8px 10px;border-radius:8px;border:1px solid #33425a;background:#0c121c;color:#f1e9d6;font:inherit;font-weight:400;width:120px}
.pf-btn{all:unset;cursor:pointer;padding:8px 13px;border-radius:8px;font-size:13px;font-weight:600;white-space:nowrap;text-align:center}
.pf-btn.primary{background:#e0a84a;color:#1b1407}
.pf-btn.quiet{border:1px solid #33425a;color:#c9d2e0}
.pf-btn:disabled{opacity:.45;cursor:not-allowed}
.pf-btn:focus-visible,.pf-link:focus-visible,input:focus-visible{outline:2px solid #e0a84a;outline-offset:2px}
.pf-note{margin:0;color:#8e9db3;font-size:13px}
.pf-warn{margin:0;color:#e0a84a;font-size:13px}
.pf-err{margin:0;color:#e8917f;font-size:13px}
.pf-src{display:flex;flex-wrap:wrap;gap:8px;font-size:12px}
.pf-src span{padding:4px 8px;border-radius:999px;border:1px solid #33425a;color:#8e9db3}
.pf-src span.ok{border-color:#3d7a52;color:#8fd1a3}
.pf-src span.no{border-color:#8a4a3f;color:#e8917f}
.pf-card{padding:14px;border:1px solid #1f2a3b;border-radius:12px;background:#111927;display:grid;gap:8px}
.pf-card h3{margin:0;font-size:15px;font-weight:650}
.pf-head{display:flex;gap:12px;align-items:baseline;justify-content:space-between;flex-wrap:wrap}
.pf-pos{color:#e0a84a;font-weight:700;margin-right:8px}
.pf-kpi{display:flex;flex-wrap:wrap;gap:10px}
.pf-kpi div{padding:8px 10px;border:1px solid #1f2a3b;border-radius:10px;background:#0c121c;min-width:96px}
.pf-kpi b{display:block;font-size:17px;font-weight:650}
.pf-kpi span{font-size:11px;color:#8e9db3}
.pf-good b{color:#8fd1a3}.pf-bad b{color:#e8917f}
.pf-card p{margin:0;font-size:13px;color:#c9d2e0}
.pf-card a{color:#e0a84a}

.pf-check{display:grid;gap:10px;padding:14px;border:1px solid #1f2a3b;border-radius:12px;background:#111927}
.pf-badge{display:inline-block;padding:3px 9px;border-radius:999px;font-size:12px;font-weight:700;letter-spacing:.02em}
.pf-badge.green{background:#1a3d2a;color:#8fd1a3}
.pf-badge.yellow{background:#3d3416;color:#e0a84a}
.pf-badge.red{background:#3d1a16;color:#e8917f}
.pf-iss{padding:10px 12px;border:1px solid #1f2a3b;border-radius:10px;background:#0c121c;display:grid;gap:4px}
.pf-iss h4{margin:0;font-size:13px;font-weight:650}
@media (max-width:760px){.pf-main,.pf-top{padding-left:16px;padding-right:16px}}
@media (max-width:640px){
.pf-top{padding-top:max(14px,env(safe-area-inset-top));gap:6px}
.pf-top h1{font-size:18px}
.pf-main{padding-bottom:max(22px,env(safe-area-inset-bottom));gap:12px}
.pf-form,.pf-check,.pf-card{padding:12px}
.pf-f input,.pf-f select{width:100%}
.pf-row{gap:10px}
.pf-btn{min-height:44px;display:inline-flex;align-items:center;justify-content:center}
}
@media (display-mode:standalone){.pf-top{padding-top:max(14px,env(safe-area-inset-top))}}
`;

const $ = (n) => (Number.isFinite(Number(n)) && n !== null && n !== undefined ? `$${Number(n).toFixed(2)}` : "n/a");


function Verdict({ check }) {
  if (!check || !check.verdict) return null;
  return (
    <div>
      <p><span className={"pf-badge " + check.verdict}>{check.verdict.toUpperCase()}</span> {check.label}</p>
      {(check.issues || []).map((i, n) => (
        <div className="pf-iss" key={n}>
          <h4><span className={"pf-badge " + i.verdict}>{i.verdict.toUpperCase()}</span> {i.title}</h4>
          <p>{i.reason}</p>
          {i.proofNeeded ? <p className="pf-warn">Proof needed: {i.proofNeeded}</p> : null}
          {i.sourceUrl ? <p className="pf-note"><a href={i.sourceUrl} target="_blank" rel="noreferrer">{i.sourceTitle || "Source"}</a>{i.fetchedAt ? ` · list cached ${i.fetchedAt}` : ""}</p> : null}
        </div>
      ))}
      {check.recallCheck && check.recallCheck.ok === false ? <p className="pf-warn">The recall check could not run. Look the product up at saferproducts.gov yourself.</p> : null}
    </div>
  );
}

function Card({ r, onDraft, busyId }) {
  const m = r.money || {};
  const profit = m.profit;
  const t = r.sourcing && r.sourcing.top && r.sourcing.top[0];
  return (
    <div className="pf-card">
      <div className="pf-head">
        <h3><span className="pf-pos">#{r.position}</span>{r.title.slice(0, 120)}</h3>
        <button className="pf-btn primary" disabled={busyId === r.id} onClick={() => onDraft(r)}>{busyId === r.id ? "Saving..." : "Make listing"}</button>
      </div>
      <p><b>Why it sells:</b> {r.demand.evidence.join(" · ") || "no demand evidence"} (demand {r.demand.score}/100) · <a href={r.amazon.url} target="_blank" rel="noreferrer">Amazon page</a>{r.amazon.listUrl ? <> · <a href={r.amazon.listUrl} target="_blank" rel="noreferrer">Best Sellers list</a></> : null}</p>
      <div className="pf-kpi">
        <div><b>{$(m.sellPrice)}</b><span>{m.sellPriceAssumed ? "sell price (assumed)" : "sell price (eBay)"}</span></div>
        {r.lane === "source-cheap" && profit ? (
          <>
            <div><b>{$(m.cost)}</b><span>source cost</span></div>
            <div className={profit.profitable ? "pf-good" : "pf-bad"}><b>{$(profit.netProfit)}</b><span>profit per sale</span></div>
            <div><b>{profit.roiPercent}%</b><span>ROI</span></div>
            <div><b>{$(profit.totalFees)}</b><span>eBay fees</span></div>
          </>
        ) : (
          <div className={m.maxBuy > 0 ? "pf-good" : "pf-bad"}><b>{m.maxBuy > 0 ? $(m.maxBuy) : "none"}</b><span>{m.maxBuy > 0 ? "max you should pay" : "no buy price pays $5"}</span></div>
        )}
      </div>
      <p className="pf-note">{m.sellPriceBasis}</p>
      {t ? <p><b>Source:</b> "{t.title.slice(0, 70)}" · {t.soldText || `${t.sold} sold`} · {t.rating} stars · {$(t.price)}{t.freeShipping ? " · free shipping" : " · shipping not included"} · <a href={t.url} target="_blank" rel="noreferrer">AliExpress listing</a> · <a href={r.sourcing.searchUrl} target="_blank" rel="noreferrer">all matches</a></p> : <p><b>Source:</b> {r.sourcing && r.sourcing.note ? r.sourcing.note : "none found"}. {m.maxBuy > 0 ? `Buy it at or under ${$(m.maxBuy)} from retail, clearance, liquidation or wholesale.` : "At this sell price fees and postage take too much to reach a $5 profit."}</p>}
      {r.matchWarning ? <p className="pf-warn">Check: {r.matchWarning}</p> : null}
      {r.brandRisk ? <p className="pf-warn">Brand check: {r.brandRisk.level}. Sell genuine items only.</p> : r.brandNote ? <p className="pf-note">{r.brandNote}</p> : null}
      {r.sellability ? <Verdict check={r.sellability} /> : null}
      {r.trend ? <p className="pf-note">Google Trends: "{r.trend.term}" {r.trend.traffic}</p> : null}
    </div>
  );
}

export default function ResearchPage() {
  const [ready, setReady] = useState(false);
  const [cats, setCats] = useState([]);
  const [picked, setPicked] = useState(["toys-and-games"]);
  const [kind, setKind] = useState("bestsellers");
  const [factor, setFactor] = useState("0.9");
  const [run, setRun] = useState(null);
  const [busy, setBusy] = useState(false);
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [query, setQuery] = useState({ title: "", brand: "" });
  const [check, setCheck] = useState(null);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    if (!requireSession()) return;
    setReady(true);
    authedFetch("/api/research/run").then((r) => r.json()).then((j) => { if (j.ok) { setCats(j.categories || []); if (j.run) setRun(j.run); } }).catch(() => {});
  }, []);

  async function start() {
    setBusy(true); setError(""); setNote("");
    try {
      const r = await authedFetch("/api/research/run", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ categories: picked, kind, ebayFactor: Number(factor) || 0.9 }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) throw new Error(j.error || "The finder could not run");
      setRun(j.run);
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }


  async function checkOne() {
    setChecking(true); setError(""); setNote("");
    try {
      const r = await authedFetch("/api/research/sellability", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: query.title, brand: query.brand }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) throw new Error(j.error || "The sell check could not run");
      setCheck(j.check);
    } catch (e) { setCheck(null); setError(e.message); } finally { setChecking(false); }
  }

  function loadFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => { try { const j = JSON.parse(String(reader.result)); if (!j || !Array.isArray(j.results)) throw new Error("not a finder file"); setRun(j); setNote(`Loaded ${j.results.length} results from ${j.generatedAt}`); setError(""); } catch { setError("That is not a finder results file (research-output/latest.json)."); } };
    reader.readAsText(file);
  }

  async function draft(r) {
    setBusyId(r.id); setError(""); setNote("");
    try {
      const resp = await authedFetch("/api/research/draft", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ item: r }) });
      const j = await resp.json().catch(() => ({}));
      if (!resp.ok || !j.ok) throw new Error(j.error || "Could not save the draft");
      setNote(`Saved "${j.item.title}" as a draft in your stock list (${j.item.sku}). ${j.note}`);
    } catch (e) { setError(e.message); } finally { setBusyId(""); }
  }

  if (!ready) return null;
  const toggle = (id) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id].slice(-2)));

  return (
    <div className="pf-root">
      <Head>
        <title>Product finder · Boss Listers</title>
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="mobile-web-app-capable" content="yes" />
      </Head>
      <style>{CSS}</style>
      <div className="pf-top">
        <div><h1>Product finder</h1><p>Top sellers with the evidence, the source, and the eBay profit. Nothing is posted or bought here.</p></div>
        <div><a className="pf-link" href="/stock">Stock</a> · <a className="pf-link" href="/listofa">Listofa tools</a></div>
      </div>
      <div className="pf-main">
        <div className="pf-form">
          <div className="pf-cats">
            {(cats.length ? cats : [{ id: "toys-and-games", label: "Toys & Games" }]).map((c) => (
              <label key={c.id} className={picked.includes(c.id) ? "on" : ""}><input type="checkbox" checked={picked.includes(c.id)} onChange={() => toggle(c.id)} />{c.label}</label>
            ))}
          </div>
          <div className="pf-row">
            <label className="pf-f">List
              <select value={kind} onChange={(e) => setKind(e.target.value)}><option value="bestsellers">Best Sellers</option><option value="new">New Releases</option></select>
            </label>
            <label className="pf-f">eBay price vs Amazon
              <input type="number" step="0.05" min="0.4" max="1.3" value={factor} onChange={(e) => setFactor(e.target.value)} />
            </label>
            <button className="pf-btn primary" disabled={busy || !picked.length} onClick={start}>{busy ? "Searching (about a minute)..." : "Find products"}</button>
            <label className="pf-btn quiet">Load a PC run<input type="file" accept="application/json,.json" hidden onChange={(e) => loadFile(e.target.files && e.target.files[0])} /></label>
          </div>
          <p className="pf-note">Up to 2 categories per run. If Amazon or AliExpress blocks this server, run it on your PC (node scripts/research-products.js) and load research-output/latest.json here.</p>
        </div>

        <SasCheck />

        <div className="pf-check">
          <h2 style={{margin:0,fontSize:16}}>Can I sell this?</h2>
          <p className="pf-note">Type a product or brand for a GREEN, YELLOW or RED verdict from official eBay policy pages, the official VeRO profile list, Listofa&apos;s VeRO screen, and a live CPSC recall lookup. This is a screen, not legal advice.</p>
          <div className="pf-row">
            <label className="pf-f" style={{flex:1,minWidth:180}}>Product
              <input style={{width:"100%"}} value={query.title} onChange={(e) => setQuery((q) => ({ ...q, title: e.target.value }))} placeholder="e.g. Owala-style water bottle" />
            </label>
            <label className="pf-f">Brand (optional)
              <input value={query.brand} onChange={(e) => setQuery((q) => ({ ...q, brand: e.target.value }))} placeholder="e.g. Owala" />
            </label>
            <button className="pf-btn primary" disabled={checking || (!query.title.trim() && !query.brand.trim())} onClick={checkOne}>{checking ? "Checking..." : "Check"}</button>
          </div>
          {check ? <Verdict check={check} /> : null}
        </div>

        {error ? <p className="pf-err">{error}</p> : null}
        {note ? <p className="pf-note">{note}</p> : null}
        {run ? (
          <>
            <div className="pf-src">{run.sources.map((s) => <span key={s.source} className={s.ok ? "ok" : "no"} title={s.detail}>{s.source}: {s.detail}</span>)}</div>
            <p className="pf-note">Run {new Date(run.generatedAt).toLocaleString()}. Amazon rank shows what sells on Amazon, AliExpress orders show what sells at the source. Real eBay sold prices are not available from any free official source, so the eBay price is labelled when it is an assumption.</p>
            {run.results.filter((r) => (r.tier || 1) < 3).map((r) => <Card key={r.id} r={r} onDraft={draft} busyId={busyId} />)}
            <p className="pf-note">{run.results.filter((r) => (r.tier || 1) >= 3).length} more items were checked and left out: fees and postage take the whole margin at their price.{run.skipped && run.skipped.length ? ` ${run.skipped.length} were skipped as not resellable (digital, Amazon devices, heavy, restricted).` : ""}</p>
          </>
        ) : <p className="pf-note">Pick a category and press Find products.</p>}
      </div>
    </div>
  );
}
