"use client";

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { authedFetch } from "../lib/clientAuth";
// The camera scanner (and the zxing fallback it loads) is only downloaded when the Scan button is pressed.
const BarcodeScanner = dynamic(() => import("./BarcodeScanner"), { ssr: false });

// Amazon sourcing check (SellerAmp-style) for the Product finder page. Reads public Amazon pages through /api/research/sas.
// Every sales, share and eBay number is an ESTIMATE and says so. Nothing is posted, bought or listed from here.
const CSS = `
.sas-card{padding:14px;border:1px solid #1f2a3b;border-radius:12px;background:#111927;display:grid;gap:10px}
.sas-card h2{margin:0;font-size:16px}
.sas-amz{padding:14px 16px;border-radius:10px;background:#5a1d16;border:2px solid #e8917f;color:#ffe3dc;font-size:17px;font-weight:700}
.sas-amz small{display:block;font-weight:400;font-size:13px;margin-top:4px}
.sas-al{padding:9px 12px;border-radius:10px;border:1px solid #1f2a3b;background:#0c121c;font-size:13px;display:grid;gap:3px}
.sas-al b{font-size:13px}
.sas-al.red{border-color:#8a4a3f}.sas-al.red b{color:#e8917f}
.sas-al.amber{border-color:#7a6422}.sas-al.amber b{color:#e0a84a}
.sas-al.info b{color:#9db4d6}
.sas-al p{margin:0;color:#c9d2e0}
.sas-tbl{width:100%;border-collapse:collapse;font-size:13px}
.sas-tbl th,.sas-tbl td{padding:7px 8px;border-bottom:1px solid #1f2a3b;text-align:right;white-space:nowrap}
.sas-tbl th:first-child,.sas-tbl td:first-child{text-align:left;white-space:normal}
.sas-tbl th{color:#8e9db3;font-weight:600;font-size:12px}
.sas-tbl tr.win td{background:#13281d}
.sas-wrap{overflow-x:auto}
.sas-pos{color:#8fd1a3}.sas-neg{color:#e8917f}
.sas-tag{display:inline-block;margin-left:6px;padding:1px 7px;border-radius:999px;font-size:11px;font-weight:700;background:#3d3416;color:#e0a84a}
.sas-tag.win{background:#1a3d2a;color:#8fd1a3}
.sas-det{font-size:12px;color:#8e9db3}
.sas-det summary{cursor:pointer;color:#c9d2e0;font-size:13px}
.sas-det table{border-collapse:collapse;margin-top:6px}
.sas-det td{padding:3px 12px 3px 0;color:#c9d2e0}
.sas-cand{display:flex;gap:10px;align-items:center;padding:8px;border:1px solid #1f2a3b;border-radius:10px;background:#0c121c;font-size:13px}
.sas-ebay{display:grid;gap:8px;margin-top:10px;padding:10px;border:1px solid #1f2a3b;border-radius:10px}
.sas-ta{width:100%;background:#0c121c;color:#f1e9d6;border:1px solid #33425a;border-radius:8px;padding:8px;font:12px/1.4 ui-monospace,monospace}
.sas-real{display:inline-block;margin-left:6px;padding:1px 7px;border-radius:999px;font-size:11px;font-weight:700}
.sas-real.yes{background:#1a3d2a;color:#8fd1a3}.sas-real.part{background:#3d3416;color:#e0a84a}.sas-real.no{background:#3d1a16;color:#e8917f}
@media (max-width:640px){
.sas-card{padding:12px;border-radius:10px}
.sas-card .pf-row{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.sas-card .pf-row>*{min-width:0!important}
.sas-card .pf-row>.pf-f:first-child{grid-column:1/-1;flex:none!important}
.sas-card .pf-f input,.sas-card .pf-f select{width:100%!important;min-height:44px;font-size:16px}
.sas-card .pf-btn{min-height:44px;display:flex!important;align-items:center;justify-content:center;padding:0 12px;font-size:14px}
.sas-card .pf-btn.primary{grid-column:1/-1}
.sas-ebay .pf-row>.pf-btn{grid-column:1/-1}
.sas-ta{font-size:16px}
.sas-cand{flex-direction:column;align-items:stretch}
.sas-det summary{padding:6px 0}
.sas-wrap{overflow:visible}
.sas-tbl,.sas-tbl tbody{display:block}
.sas-tbl thead{display:none}
.sas-tbl tr{display:grid;grid-template-columns:1fr 1fr;gap:2px 12px;padding:10px;margin-bottom:8px;border:1px solid #1f2a3b;border-radius:10px;background:#0c121c}
.sas-tbl tr.win{background:#13281d;border-color:#3d7a52}
.sas-tbl td{display:block;border:0;padding:3px 0;text-align:left;white-space:normal}
.sas-tbl td:first-child{grid-column:1/-1;font-weight:650;font-size:14px}
.sas-tbl td[data-label]:not(:first-child)::before{content:attr(data-label);display:block;font-size:11px;color:#8e9db3;font-weight:600}
.sas-tbl td[colspan]{grid-column:1/-1}
.pf-kpi div{flex:1 1 40%;min-width:0}
.sas-amz{font-size:16px}
}
.sas-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}
`;

const $ = (n) => (n === null || n === undefined || !Number.isFinite(Number(n)) ? "n/a" : Number(n) < 0 ? `-$${Math.abs(Number(n)).toFixed(2)}` : `$${Number(n).toFixed(2)}`);
const N = (n) => (n === null || n === undefined || !Number.isFinite(Number(n)) ? "n/a" : Math.round(Number(n)).toLocaleString("en-US"));
const cls = (n) => (Number(n) > 0 ? "sas-pos" : Number(n) < 0 ? "sas-neg" : "");

function post(body) {
  return authedFetch("/api/research/sas", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, j: await r.json().catch(() => ({})) }));
}

function readFile(file, as) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result));
    fr.onerror = () => reject(new Error("Could not read that file"));
    if (as === "dataurl") fr.readAsDataURL(file); else fr.readAsText(file);
  });
}

// Shrinks a big phone photo before it is sent (the server limit is 9 MB, and the barcode reader does not need more than ~2000 px).
function shrinkPhoto(file) {
  return new Promise((resolve) => {
    if (file.size < 1.5 * 1024 * 1024) return readFile(file, "dataurl").then(resolve, () => resolve(null));
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, 2200 / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL("image/jpeg", 0.9));
    };
    img.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
    img.src = url;
  });
}

function Alerts({ alerts }) {
  if (!alerts || !alerts.length) return null;
  return (
    <div style={{ display: "grid", gap: 8 }}>
      {alerts.filter((a) => a.code !== "amazon-on-listing").map((a) => (
        <div key={a.code} className={"sas-al " + a.level}><b>{a.level === "red" ? "STOP: " : a.level === "amber" ? "Careful: " : "Note: "}{a.title}</b><p>{a.reason}</p></div>
      ))}
    </div>
  );
}

function Channels({ r }) {
  const rows = r.channels || [];
  return (
    <div style={{ display: "grid", gap: 8 }}>
      <div className="sas-wrap">
        <table className="sas-tbl">
          <thead><tr><th>Way to sell</th><th>Sell price</th><th>Fees + your costs</th><th>Profit per sale</th><th>Sales a month (est.)</th><th>Profit a month</th><th>ROI</th><th>Cash tied up</th><th>Days to sell out</th></tr></thead>
          <tbody>
            {rows.map((c) => c.unavailable ? (
              <tr key={c.id}><td>{c.label}</td><td colSpan={8} style={{ textAlign: "left", color: "#8e9db3" }}>Not priced: {c.reason}</td></tr>
            ) : (
              <tr key={c.id} className={r.winner && r.winner.id === c.id ? "win" : ""}>
                <td data-label="Way to sell">{c.label}{r.winner && r.winner.id === c.id ? <span className="sas-tag win">WINNER</span> : null}{c.id === "ebay" && c.real ? <span className={"sas-real " + (c.real.price === "assumed" && c.real.units === "assumed" ? "no" : c.real.price !== "assumed" && c.real.units !== "assumed" ? "yes" : "part")}>{c.real.price === "assumed" && c.real.units === "assumed" ? "ASSUMED" : c.real.price !== "assumed" && c.real.units !== "assumed" ? "REAL" : "PART REAL"}</span> : null}{c.sitsLong && !c.needsCost ? <span className="sas-tag">may sit over 90 days</span> : null}</td>
                <td data-label="Sell price">{$(c.price)}</td>
                <td data-label="Fees + your costs">{$(c.perUnit.reduce((a, x) => a + x.amount, 0))}</td>
                <td data-label="Profit per sale" className={c.needsCost ? "" : cls(c.profit)}>{c.needsCost ? <span title="Type a buy cost">buy at {$(c.breakEvenCost)} or less</span> : $(c.profit)}</td>
                <td data-label="Sales a month (est.)">{c.monthlyUnits == null ? "n/a" : N(c.monthlyUnits)}</td>
                <td data-label="Profit a month" className={c.needsCost ? "" : cls(c.monthlyProfit)}>{c.needsCost ? "needs cost" : $(c.monthlyProfit)}</td>
                <td data-label="ROI" className={c.needsCost ? "" : cls(c.roiPercent)}>{c.needsCost ? "-" : `${c.roiPercent}%`}</td>
                <td data-label="Cash tied up">{c.needsCost ? "-" : $(c.cashTied)}</td>
                <td data-label="Days to sell out">{c.daysToSell == null ? "n/a" : `${N(c.daysToSell)}${c.turnsPerYear ? ` (${c.turnsPerYear}x/yr)` : ""}`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {r.winner && r.winner.message ? <p className="pf-note"><b>{r.winner.message}</b></p> : null}
      {rows.filter((c) => !c.unavailable).map((c) => (
        <details className="sas-det" key={c.id}>
          <summary>Where the fees go: {c.label} (break-even buy price {$(c.breakEvenCost)}{c.sharePercent != null ? `, your estimated share ${c.sharePercent}% of Amazon sales` : ""})</summary>
          <table><tbody>
            {c.perUnit.map((x) => <tr key={x.key}><td>{x.label}</td><td>{$(x.amount)}</td></tr>)}
          </tbody></table>
          {c.priceBasis ? <p>{c.priceBasis}</p> : null}
          {c.unitsBasis ? <p>{c.unitsBasis}</p> : null}
          {c.note ? <p>{c.note}</p> : null}
          {c.unitsNote ? <p>{c.unitsNote}</p> : null}
        </details>
      ))}
    </div>
  );
}

export default function SasCheck({ initialResult = null }) {
  const [query, setQuery] = useState("");
  const [cost, setCost] = useState("");
  const [set, setSet] = useState({ zone: "", packagingCost: "", stockUnits: "", ebayUnits: "", placement: "" });
  const [ov, setOv] = useState({ l: "", w: "", h: "", oz: "", price: "" });
  const [eb, setEb] = useState({ csv: "", name: "", days: "30", match: "", price: "", units: "" });
  const [scanning, setScanning] = useState(false);
  const [res, setRes] = useState(initialResult);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  function settingsBody() {
    const s = {};
    const num = (v) => (v !== "" && Number.isFinite(Number(v)) ? Number(v) : undefined);
    if (num(set.zone) !== undefined) s.usps = { ...(s.usps || {}), zone: num(set.zone) };
    if (num(set.packagingCost) !== undefined) s.usps = { ...(s.usps || {}), packagingCost: num(set.packagingCost) };
    if (num(set.stockUnits) !== undefined) s.stockUnits = num(set.stockUnits);
    if (set.placement) s.fba = { inboundPlacement: set.placement };
    return s;
  }
  function common() {
    const o = {};
    const f = (x) => (x !== "" && Number(x) > 0 ? Number(x) : null);
    if (f(ov.l) && f(ov.w) && f(ov.h)) o.dims = { lengthIn: f(ov.l), widthIn: f(ov.w), heightIn: f(ov.h) };
    if (f(ov.oz)) o.weightOz = f(ov.oz);
    if (f(ov.price)) o.price = f(ov.price);
    const ebay = { csv: eb.csv || "", days: eb.days === "" ? null : Number(eb.days), match: eb.match || "", soldPrice: eb.price === "" ? null : Number(eb.price), monthlyUnits: eb.units !== "" ? Number(eb.units) : set.ebayUnits === "" ? null : Number(set.ebayUnits) };
    return { cost: cost === "" ? null : Number(cost), settings: settingsBody(), ebay, overrides: o };
  }

  async function run(body, label) {
    setBusy(true); setErr(""); setMsg(label || "");
    try {
      const { status, j } = await post(body);
      if (status === 401) throw new Error("Please sign in again.");
      if (status === 409) throw new Error(j.error);
      if (!j || (j.ok === false && !j.error && !j.fallback)) throw new Error("The Amazon check could not finish");
      setRes(j);
      setMsg("");
    } catch (e) { setErr(e.message); setMsg(""); } finally { setBusy(false); }
  }

  const look = (pick) => { if (!query.trim()) return; run({ mode: "lookup", query, pick, ...common() }, "Reading Amazon, one page at a time (about 10 seconds)..."); };
  const recalc = () => (res && res.snapshot ? run({ mode: "recompute", snapshot: res.snapshot, ...common() }) : null);

  // A barcode read by the camera (or typed in the scanner): look it up straight away.
  function onScanned(code) {
    setScanning(false); setQuery(code);
    run({ mode: "lookup", query: code, ...common() }, `Scanned ${code}. Reading Amazon, one page at a time (about 10 seconds)...`);
  }
  // The home-screen shortcut "Scan barcode" opens /research?scan=1.
  useEffect(() => { if (typeof window !== "undefined" && /[?&]scan=1\b/.test(window.location.search)) setScanning(true); }, []);

  async function onPhoto(file) {
    if (!file) return;
    const image = await shrinkPhoto(file);
    if (!image) { setErr("Could not read that photo."); return; }
    run({ mode: "photo", image, ...common() }, "Reading the photo, then Amazon...");
  }
  async function onPcFile(file) {
    if (!file) return;
    try {
      const j = JSON.parse(await readFile(file, "text"));
      if (!j || !j.snapshot) throw new Error("x");
      setErr(""); setMsg(`Loaded the PC lookup (${j.source || "saved"}, ${j.fetchedAt || ""}). Change the cost and press Recalculate: Amazon is not asked again.`);
      const out = await post({ mode: "recompute", snapshot: j.snapshot, ...common() });
      setRes(out.j);
    } catch { setErr("That is not a lookup file (research-output/sas-latest.json from node scripts/sas-lookup.js)."); }
  }
  async function onPage(file) {
    if (!file) return;
    try { run({ mode: "page", html: await readFile(file, "text"), ...common() }, "Reading the saved page..."); } catch (e) { setErr(e.message); }
  }

  const L = res && res.ok ? res.listing || {} : null;
  const amz = res && res.ok && res.alerts && res.alerts.find((a) => a.code === "amazon-on-listing");
  const s = res && res.ok ? res.sales : null;
  const k = res && res.ok ? res.sellers || {} : null;
  const noSize = res && res.ok && res.channels && res.channels.some((c) => c.unavailable && /size|weight/i.test(c.reason || ""));

  return (
    <div className="sas-card">
      <style>{CSS}</style>
      <h2>Amazon check</h2>
      <p className="pf-note">Type a product name, paste an Amazon link, or enter an ASIN or barcode (UPC / EAN). Or take a photo of the item or its barcode. You get estimated sales, sellers, fees and the profit for Amazon FBA, Amazon FBM (shipped from New Bedford) and eBay. Sales, your share and the eBay figures are estimates, labelled as such.</p>
      <div className="pf-row">
        <label className="pf-f" style={{ flex: 1, minWidth: 220 }}>Product, link, ASIN or barcode
          <input style={{ width: "100%" }} value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") look(); }} placeholder="silicone spatula set  |  B0C1234567  |  036000291452  |  amazon.com/dp/..." />
        </label>
        <label className="pf-f">What I'd pay each ($)
          <input type="number" step="0.01" min="0" value={cost} onChange={(e) => setCost(e.target.value)} placeholder="8.00" style={{ width: 100 }} />
        </label>
        <button className="pf-btn primary" disabled={busy || !query.trim()} onClick={() => look()}>{busy ? "Working..." : "Check"}</button>
        <button className="pf-btn quiet sas-scan" disabled={busy} onClick={() => setScanning(true)}>Scan barcode</button>
        <label className="pf-btn quiet">Take photo<input type="file" accept="image/*" capture="environment" hidden onChange={(e) => { onPhoto(e.target.files && e.target.files[0]); e.target.value = ""; }} /></label>
        <label className="pf-btn quiet">Choose photo<input type="file" accept="image/*" hidden onChange={(e) => { onPhoto(e.target.files && e.target.files[0]); e.target.value = ""; }} /></label>
      </div>
      {scanning ? <BarcodeScanner onCode={onScanned} onClose={() => setScanning(false)} /> : null}
      <details className="sas-det">
        <summary>My numbers (postage zone, packaging, stock, my own eBay sales)</summary>
        <div className="pf-row" style={{ marginTop: 8 }}>
          <label className="pf-f">USPS zone (1-9)<input type="number" min="1" max="9" value={set.zone} onChange={(e) => setSet({ ...set, zone: e.target.value })} placeholder="5" style={{ width: 80 }} /></label>
          <label className="pf-f">Box + tape each ($)<input type="number" step="0.05" value={set.packagingCost} onChange={(e) => setSet({ ...set, packagingCost: e.target.value })} placeholder="0.60" style={{ width: 90 }} /></label>
          <label className="pf-f">Units in one buy<input type="number" min="1" value={set.stockUnits} onChange={(e) => setSet({ ...set, stockUnits: e.target.value })} placeholder="12" style={{ width: 90 }} /></label>
          <label className="pf-f">Amazon inbound split
            <select value={set.placement} onChange={(e) => setSet({ ...set, placement: e.target.value })} style={{ width: 170 }}>
              <option value="">Minimal split, mid fee</option><option value="optimized">Amazon-optimized (no fee)</option><option value="minimal-low">Minimal split, low fee</option><option value="minimal-high">Minimal split, high fee</option>
            </select>
          </label>
          <label className="pf-f">Price if Amazon hid it ($)<input type="number" step="0.01" min="0" value={ov.price} onChange={(e) => setOv({ ...ov, price: e.target.value })} placeholder="from the page" style={{ width: 120 }} /></label>
          {res && res.snapshot ? <button className="pf-btn quiet" disabled={busy} onClick={recalc}>Recalculate</button> : null}
        </div>
        <div className="sas-ebay">
          <b>Real eBay numbers</b>
          <p className="pf-note">Without these the eBay figures are guesses (90% of the Amazon price, 5% of Amazon&apos;s sales). Use the sold results from eBay Seller Hub &gt; Research &gt; Product research (copy the table, or load a CSV), or your own Orders report, or type the numbers.</p>
          <div className="pf-row">
            <label className="pf-btn quiet">Load eBay CSV<input type="file" accept=".csv,.tsv,.txt,text/csv,text/plain" hidden onChange={async (e) => { const f = e.target.files && e.target.files[0]; e.target.value = ""; if (!f) return; try { setEb((x) => ({ ...x, csv: "", name: "" })); const t = await readFile(f, "text"); setEb((x) => ({ ...x, csv: t, name: f.name })); } catch (er) { setErr(er.message); } }} /></label>
            <label className="pf-f">Days the search covered<input type="number" min="1" value={eb.days} onChange={(e) => setEb({ ...eb, days: e.target.value })} style={{ width: 90 }} /></label>
            <label className="pf-f">Only titles with (optional)<input value={eb.match} onChange={(e) => setEb({ ...eb, match: e.target.value })} placeholder="water beads" style={{ width: 150 }} /></label>
            <label className="pf-f">My sold price ($)<input type="number" step="0.01" min="0" value={eb.price} onChange={(e) => setEb({ ...eb, price: e.target.value })} style={{ width: 100 }} placeholder="from data" /></label>
            <label className="pf-f">eBay sold a month<input type="number" min="0" value={eb.units} onChange={(e) => setEb({ ...eb, units: e.target.value })} style={{ width: 110 }} placeholder="from data" /></label>
          </div>
          <textarea className="sas-ta" rows={3} value={eb.csv} onChange={(e) => setEb({ ...eb, csv: e.target.value, name: e.target.value ? "pasted table" : "" })} placeholder="...or paste the sold results table here, heading row first" />
          {eb.name ? <p className="pf-note">Using: {eb.name} ({eb.csv.length.toLocaleString("en-US")} characters). Press Recalculate.</p> : null}
        </div>
        <p className="sas-det">Postage is USPS Ground Advantage commercial price from zip 02740. Change the zone to match where the buyer is.</p>
      </details>
      <div className="pf-row">
        <label className="pf-btn quiet">Load a PC lookup<input type="file" accept="application/json,.json" hidden onChange={(e) => { onPcFile(e.target.files && e.target.files[0]); e.target.value = ""; }} /></label>
        <label className="pf-btn quiet">Use a saved Amazon page<input type="file" accept=".html,.htm,text/html" hidden onChange={(e) => { onPage(e.target.files && e.target.files[0]); e.target.value = ""; }} /></label>
      </div>
      {msg ? <p className="pf-note">{msg}</p> : null}
      {err ? <p className="pf-err">{err}</p> : null}

      {res && !res.ok ? (
        <div style={{ display: "grid", gap: 8 }}>
          <p className="pf-err"><b>{res.error || "Could not check that."}</b></p>
          {res.fallback ? <p className="pf-warn">{res.fallback}</p> : null}
          {res.needsPrice && res.snapshot ? (
            <div className="pf-row">
              <label className="pf-f">Price on Amazon ($)<input type="number" step="0.01" min="0" value={ov.price} onChange={(e) => setOv({ ...ov, price: e.target.value })} style={{ width: 110 }} placeholder="5.99" /></label>
              <button className="pf-btn primary" disabled={busy || !ov.price} onClick={recalc}>Work it out</button>
            </div>
          ) : null}
          {res.limit ? <p className="pf-warn">{res.limit}</p> : null}
          {res.photo && res.photo.notes ? res.photo.notes.map((n, i) => <p className="pf-note" key={i}>{n}</p>) : null}
        </div>
      ) : null}

      {res && res.ok ? (
        <div style={{ display: "grid", gap: 12 }}>
          {amz ? <div className="sas-amz">AMAZON SELLS THIS ITEM<small>{amz.reason} Your share of sales will be much smaller than usual.</small></div> : null}
          <div>
            <h3 style={{ margin: 0, fontSize: 15 }}>{L.title}</h3>
            <p className="pf-note">{L.brand ? `${L.brand} · ` : ""}ASIN {res.asin} · {$(L.price)}{L.priceSource && L.priceSource !== "buy box" ? ` (${L.priceSource})` : ""} · {L.mainRank ? `rank #${N(L.mainRank)} in ${L.mainCategory || "its category"}` : "no rank on the page"} · <a href={`https://www.amazon.com/dp/${res.asin}`} target="_blank" rel="noreferrer">open on Amazon</a> · found by {res.matchedBy || "n/a"} · {res.source}{res.fetchedAt ? ` · ${new Date(res.fetchedAt).toLocaleString()}` : ""}</p>
            {res.photo ? res.photo.notes.map((n, i) => <p className="pf-note" key={i}>Photo: {n}</p>) : null}
          </div>
          <Alerts alerts={res.alerts} />
          <div className="pf-kpi">
            <div><b>{s && s.ok ? `~${N(s.monthly)}` : "n/a"}</b><span>{s && s.ok ? `Amazon sales a month, ESTIMATE (likely ${N(s.low)} to ${N(s.high)}${s.rough ? ", rough" : ""})` : "sales estimate: " + ((s && s.reason) || "no rank")}</span></div>
            <div><b>{k.total == null ? "n/a" : k.total}</b><span>new sellers{k.estimated ? " (estimated from the page)" : ""}</span></div>
            <div><b>{k.fba}</b><span>FBA</span></div>
            <div><b>{k.fbm}</b><span>FBM</span></div>
            <div className={k.amazonSells ? "pf-bad" : "pf-good"}><b>{k.amazonSells ? "YES" : "No"}</b><span>Amazon sells it</span></div>
          </div>
          {s && s.ok ? <p className="pf-note">Estimate from {s.source} (rank table, not Amazon data; about 7 in 10 products land within 2x). {s.notes && s.notes[0] ? s.notes[0] : ""}</p> : null}
          {noSize ? (
            <div className="pf-row">
              <p className="pf-warn" style={{ flexBasis: "100%" }}>The page did not show the package size or weight, so FBA cannot be priced. Type them from the box or the Amazon "Product information" list:</p>
              {["l:Length in", "w:Width in", "h:Height in", "oz:Weight oz"].map((x) => { const [key, label] = x.split(":"); return <label className="pf-f" key={key}>{label}<input type="number" step="0.1" min="0" value={ov[key]} onChange={(e) => setOv({ ...ov, [key]: e.target.value })} style={{ width: 90 }} /></label>; })}
              <button className="pf-btn quiet" disabled={busy} onClick={recalc}>Recalculate</button>
            </div>
          ) : null}
          {res.ebay ? <p className="pf-note"><b>eBay data:</b> <span className={"sas-real " + (res.ebay.allReal ? "yes" : res.ebay.anyReal ? "part" : "no")}>{res.ebay.allReal ? "REAL" : res.ebay.anyReal ? "PART REAL" : "ASSUMED"}</span> {res.ebay.summary}{res.ebay.activeListings != null ? ` ${N(res.ebay.activeListings)} active eBay listings.` : ""}</p> : null}
          <Channels r={res} />
          {res.notes && res.notes.length ? <details className="sas-det"><summary>Notes and assumptions</summary>{res.notes.map((n, i) => <p key={i}>{n}</p>)}</details> : null}
          {res.candidates && res.candidates.length > 1 ? (
            <details className="sas-det">
              <summary>Other Amazon matches for this search ({res.candidates.length - 1}). The top one was used: make sure it is the same product.</summary>
              <div style={{ display: "grid", gap: 6, marginTop: 6 }}>
                {res.candidates.slice(0, 8).map((c) => (
                  <div className="sas-cand" key={c.asin}>
                    <span style={{ flex: 1 }}>{c.title.slice(0, 110)} · {$(c.price)} · {c.asin}{c.boughtPastMonth ? ` · ${N(c.boughtPastMonth)}+ bought last month` : ""}</span>
                    <button className="pf-btn quiet" disabled={busy || c.asin === res.asin} onClick={() => look(c.asin)}>{c.asin === res.asin ? "Using" : "Use this"}</button>
                  </div>
                ))}
              </div>
            </details>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
