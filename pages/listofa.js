"use client";

import { useEffect, useState } from "react";
import Head from "next/head";
import { authedFetch, requireSession } from "../lib/clientAuth";

// Listofa tools screen. Same operator console look as Stock and Storefronts.
// Every action calls POST /api/listofa/tools. It calculates and drafts only; nothing is posted or bought.
const CSS = `
.lf-root{min-height:100vh;background:#0c121c;color:#f1e9d6;font:15px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;font-variant-numeric:tabular-nums}
.lf-root *{box-sizing:border-box}
.lf-top{display:flex;align-items:baseline;justify-content:space-between;gap:16px;padding:20px 28px;border-bottom:1px solid #1f2a3b;flex-wrap:wrap}
.lf-top h1{margin:0;font-size:20px;font-weight:650;letter-spacing:-.01em}
.lf-top p{margin:0;color:#8e9db3;font-size:13px}
.lf-link{color:#e0a84a;font-size:13px}
.lf-grid{display:grid;grid-template-columns:200px 1fr;min-height:calc(100vh - 70px)}
.lf-nav{border-right:1px solid #1f2a3b;padding:12px 8px;position:sticky;top:0;align-self:start}
.lf-nav button{all:unset;display:block;width:100%;padding:9px 12px;border-radius:8px;cursor:pointer;color:#c9d2e0}
.lf-nav button:hover{background:#151e2d}
.lf-nav button[aria-current="true"]{background:#182235;color:#f1e9d6}
.lf-nav button:focus-visible,.lf-btn:focus-visible,.lf-link:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{outline:2px solid #e0a84a;outline-offset:2px}
.lf-main{padding:22px 28px;display:grid;gap:16px;align-content:start;max-width:820px}
.lf-main h2{margin:0;font-size:17px;font-weight:650}
.lf-note{margin:0;color:#8e9db3;font-size:13px}
.lf-warn{margin:0;color:#e0a84a;font-size:13px}
.lf-err{margin:0;color:#e8917f;font-size:13px}
.lf-form{display:grid;gap:12px;padding:14px;border:1px solid #1f2a3b;border-radius:12px;background:#111927}
.lf-row{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px}
.lf-f{display:grid;gap:5px;font-size:12px;color:#8e9db3;font-weight:600}
.lf-f input,.lf-f select,.lf-f textarea{width:100%;padding:8px 10px;border-radius:8px;border:1px solid #33425a;background:#0c121c;color:#f1e9d6;font:inherit;font-weight:400}
.lf-f textarea{min-height:88px;resize:vertical}
.lf-acts{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.lf-btn{all:unset;cursor:pointer;padding:8px 13px;border-radius:8px;font-size:13px;font-weight:600;white-space:nowrap;text-align:center}
.lf-btn.primary{background:#e0a84a;color:#1b1407}
.lf-btn.primary:hover{background:#eab865}
.lf-btn.quiet{border:1px solid #33425a;color:#c9d2e0}
.lf-btn.quiet:hover{border-color:#8e9db3;color:#f1e9d6}
.lf-btn:disabled{opacity:.45;cursor:not-allowed}
.lf-out{margin:0;padding:14px;border:1px solid #1f2a3b;border-radius:12px;background:#0c121c;overflow:auto;white-space:pre-wrap;word-break:break-word;font:13px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;color:#c9d2e0}
.lf-kpi{display:flex;flex-wrap:wrap;gap:10px}
.lf-kpi div{padding:10px 12px;border:1px solid #1f2a3b;border-radius:10px;background:#111927;min-width:110px}
.lf-kpi b{display:block;font-size:20px;font-weight:650}
.lf-kpi span{font-size:12px;color:#8e9db3}
.lf-pin{width:100%;max-width:280px;height:auto;border-radius:12px;border:1px solid #1f2a3b;background:#0c121c;display:block}
.lf-list{margin:0;padding-left:18px;color:#c9d2e0}
.lf-list li{margin:4px 0}
@media (max-width:760px){
  .lf-grid{grid-template-columns:1fr}
  .lf-nav{position:static;border-right:0;border-bottom:1px solid #1f2a3b;display:flex;overflow-x:auto;gap:4px;padding:8px}
  .lf-nav button{width:auto;white-space:nowrap}
  .lf-main,.lf-top{padding-left:16px;padding-right:16px}
}
`;

const TABS = [
  { id: "profit", label: "Profit" },
  { id: "comps", label: "Comps" },
  { id: "listing", label: "Listing" },
  { id: "vero", label: "VeRO" },
  { id: "arbitrage", label: "Arbitrage" },
  { id: "temu", label: "Temu" },
  { id: "alibaba", label: "Alibaba" },
  { id: "boxem", label: "Boxem" },
  { id: "pins", label: "Pins" },
];

const money = (n) => (Number.isFinite(Number(n)) ? `$${Number(n).toFixed(2)}` : "—");
const parsePrices = (text) => String(text || "").split(/[\s,;]+/).map((s) => s.replace(/^\$/, "")).filter(Boolean);

function Field({ label, children }) {
  return <label className="lf-f">{label}{children}</label>;
}
function Num({ value, onChange, step = "0.01", min = "0", placeholder }) {
  return <input type="number" min={min} step={step} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />;
}

async function callTool(tool, body) {
  const r = await authedFetch("/api/listofa/tools", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ tool, ...body }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.ok === false) throw new Error(j.error || j.aiError || "That tool failed");
  return j;
}

function downloadText(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

function Kpis({ items }) {
  return <div className="lf-kpi">{items.map((it) => <div key={it.label}><b>{it.value}</b><span>{it.label}</span></div>)}</div>;
}

export default function ListofaPage() {
  const [ready, setReady] = useState(false);
  const [tab, setTab] = useState("profit");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [result, setResult] = useState(null);

  const [profit, setProfit] = useState({ marketplace: "ebay", listPrice: "25", cogs: "8", shippingCharged: "0", actualPostage: "6.50", promotedRate: "2", referralRate: "15", fbaFee: "3.50", inboundShipping: "0", targetProfit: "5" });
  const [comps, setComps] = useState({ prices: "", activeCount: "" });
  const [listing, setListing] = useState({ title: "", brand: "", model: "", color: "", size: "", condition: "used", features: "", keywords: "", flaws: "", included: "", notes: "" });
  const [vero, setVero] = useState({ brandOrTerm: "", title: "" });
  const [arb, setArb] = useState({ productName: "", sourcePrice: "", sourceShipping: "0", soldPrices: "", activeCount: "", postage: "6.50", minMargin: "30", veroRisk: "Low", niche: "Consumer Electronics" });
  const [temu, setTemu] = useState({ productName: "", temuPrice: "", temuShipping: "0", soldPrices: "", unitsSold90: "", activeCount: "", postage: "5", promotedRate: "2", veroRisk: "Low" });
  const [ali, setAli] = useState({ productName: "", factoryUnitPrice: "", orderQuantity: "20", shippingPreference: "air", unitWeightKg: "0.5", freightPerUnit: "", dutyPct: "0", soldPrices: "", unitsSold90: "", activeCount: "", postage: "5", promotedRate: "2", veroRisk: "Low" });
  const [boxem, setBoxem] = useState({ brand: "", category: "", buyBoxPrice: "25", fbaFee: "", referralRate: "15", cogs: "8", inboundShipping: "0" });
  const [pin, setPin] = useState({ productTitle: "", brand: "", price: "", comparePrice: "", condition: "Very Good", category: "", keyFeatures: "", imageDataUrl: "" });
  const [brands, setBrands] = useState(null);

  useEffect(() => { if (requireSession()) setReady(true); }, []);

  async function run(tool, body) {
    setBusy(true);
    setError("");
    setNote("");
    try {
      const j = await callTool(tool, body);
      setResult({ tool, data: j });
      if (j.aiError) setNote(j.aiError);
      return j;
    } catch (e) {
      setResult(null);
      setError(e.message || "That tool failed");
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function loadBrands(category) {
    const j = await run("boxem", category ? { category } : {});
    if (j && j.brands) setBrands(j);
  }

  function onPinPhoto(file) {
    if (!file) return setPin((p) => ({ ...p, imageDataUrl: "" }));
    if (file.size > 5 * 1024 * 1024) return setError("Keep the pin photo under 5 MB");
    const reader = new FileReader();
    reader.onload = () => setPin((p) => ({ ...p, imageDataUrl: String(reader.result || "") }));
    reader.onerror = () => setError("The photo could not be read");
    reader.readAsDataURL(file);
  }

  if (!ready) return null;

  const amazon = profit.marketplace === "amazon";
  const listingFacts = {
    title: listing.title, brand: listing.brand, model: listing.model, color: listing.color, size: listing.size,
    condition: listing.condition, features: listing.features.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean),
    keywords: listing.keywords.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean),
    flaws: listing.flaws.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean), included: listing.included,
  };
  const pinFacts = { productTitle: pin.productTitle, brand: pin.brand, price: Number(pin.price) || 0, comparePrice: Number(pin.comparePrice) || 0, condition: pin.condition, category: pin.category, keyFeatures: pin.keyFeatures.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean) };
  const svg = result && (result.tool === "pin-svg" || result.tool === "pin-copy" || result.tool === "pin-copy-ai") ? result.data.svg : null;
  const copy = result && result.data && result.data.copy;

  const shell = (children) => (
    <>
      <Head><title>Listofa tools · Boss Listers</title></Head>
      <main className="lf-root">
        <style dangerouslySetInnerHTML={{ __html: CSS }} />
        {children}
      </main>
    </>
  );

  return shell(
    <>
      <header className="lf-top">
        <div>
          <h1>Listofa tools</h1>
          <p>Research and drafts only. Nothing is posted or bought. · <a className="lf-link" href="/stock">Stock</a> · <a className="lf-link" href="/storefronts">Storefronts</a></p>
        </div>
      </header>
      <div className="lf-grid">
        <nav className="lf-nav" aria-label="Listofa tools">
          {TABS.map((t) => (
            <button key={t.id} type="button" aria-current={tab === t.id ? "true" : undefined} onClick={() => { setTab(t.id); setError(""); setNote(""); }}>{t.label}</button>
          ))}
        </nav>
        <section className="lf-main" aria-labelledby="lf-current">
          {tab === "profit" && (
            <>
              <h2 id="lf-current">Profit calculator</h2>
              <p className="lf-note">eBay fees are 13.25% + $0.30, plus promoted ads and postage. Amazon FBA uses the referral fee and the FBA pick-and-pack fee.</p>
              <form className="lf-form" onSubmit={(e) => { e.preventDefault(); run("profit", amazon ? { marketplace: "amazon", listPrice: profit.listPrice, cogs: profit.cogs, referralRate: profit.referralRate, fbaFee: profit.fbaFee, inboundShipping: profit.inboundShipping } : { marketplace: "ebay", listPrice: profit.listPrice, cogs: profit.cogs, shippingCharged: profit.shippingCharged, actualPostage: profit.actualPostage, promotedRate: profit.promotedRate }); }}>
                <div className="lf-row">
                  <Field label="Marketplace">
                    <select value={profit.marketplace} onChange={(e) => setProfit({ ...profit, marketplace: e.target.value })}>
                      <option value="ebay">eBay</option>
                      <option value="amazon">Amazon FBA</option>
                    </select>
                  </Field>
                  <Field label="List price"><Num value={profit.listPrice} onChange={(v) => setProfit({ ...profit, listPrice: v })} /></Field>
                  <Field label="Your cost (COGS)"><Num value={profit.cogs} onChange={(v) => setProfit({ ...profit, cogs: v })} /></Field>
                  {amazon ? (
                    <>
                      <Field label="Referral fee %"><Num value={profit.referralRate} onChange={(v) => setProfit({ ...profit, referralRate: v })} step="0.1" /></Field>
                      <Field label="FBA fee"><Num value={profit.fbaFee} onChange={(v) => setProfit({ ...profit, fbaFee: v })} /></Field>
                      <Field label="Inbound shipping"><Num value={profit.inboundShipping} onChange={(v) => setProfit({ ...profit, inboundShipping: v })} /></Field>
                    </>
                  ) : (
                    <>
                      <Field label="Buyer pays shipping"><Num value={profit.shippingCharged} onChange={(v) => setProfit({ ...profit, shippingCharged: v })} /></Field>
                      <Field label="Your postage cost"><Num value={profit.actualPostage} onChange={(v) => setProfit({ ...profit, actualPostage: v })} /></Field>
                      <Field label="Promoted ad %"><Num value={profit.promotedRate} onChange={(v) => setProfit({ ...profit, promotedRate: v })} step="0.5" /></Field>
                    </>
                  )}
                </div>
                <div className="lf-acts">
                  <button className="lf-btn primary" disabled={busy}>Work out profit</button>
                  {!amazon && (
                    <>
                      <Field label="Keep at least">
                        <Num value={profit.targetProfit} onChange={(v) => setProfit({ ...profit, targetProfit: v })} />
                      </Field>
                      <button type="button" className="lf-btn quiet" disabled={busy} onClick={() => run("max-buy", { listPrice: profit.listPrice, actualPostage: profit.actualPostage, promotedRate: profit.promotedRate, targetProfit: profit.targetProfit })}>Max I can pay</button>
                    </>
                  )}
                </div>
              </form>
            </>
          )}

          {tab === "comps" && (
            <>
              <h2 id="lf-current">Sold comps</h2>
              <p className="lf-note">Paste sold prices you already have, one per line or separated by commas. These are seller-supplied prices, not confirmed marketplace data.</p>
              <form className="lf-form" onSubmit={(e) => { e.preventDefault(); run("comps", { prices: parsePrices(comps.prices), activeCount: comps.activeCount || undefined }); }}>
                <Field label="Sold prices"><textarea value={comps.prices} onChange={(e) => setComps({ ...comps, prices: e.target.value })} placeholder="24.99&#10;22.00&#10;27.50" required /></Field>
                <Field label="Active listings now (optional)"><Num value={comps.activeCount} onChange={(v) => setComps({ ...comps, activeCount: v })} step="1" /></Field>
                <div className="lf-acts"><button className="lf-btn primary" disabled={busy}>Summarize comps</button></div>
              </form>
            </>
          )}

          {tab === "listing" && (
            <>
              <h2 id="lf-current">Listing writer</h2>
              <p className="lf-note">Drafts an eBay title and description and an Amazon title, bullets and search terms. The AI button uses Boss Listers' existing AI step when it is set up; otherwise you get the free draft. Nothing is listed.</p>
              <form className="lf-form" onSubmit={(e) => { e.preventDefault(); run("listing", { facts: listingFacts }); }}>
                <div className="lf-row">
                  <Field label="Item name"><input value={listing.title} onChange={(e) => setListing({ ...listing, title: e.target.value })} required /></Field>
                  <Field label="Brand"><input value={listing.brand} onChange={(e) => setListing({ ...listing, brand: e.target.value })} /></Field>
                  <Field label="Model"><input value={listing.model} onChange={(e) => setListing({ ...listing, model: e.target.value })} /></Field>
                  <Field label="Color"><input value={listing.color} onChange={(e) => setListing({ ...listing, color: e.target.value })} /></Field>
                  <Field label="Size"><input value={listing.size} onChange={(e) => setListing({ ...listing, size: e.target.value })} /></Field>
                  <Field label="Condition">
                    <select value={listing.condition} onChange={(e) => setListing({ ...listing, condition: e.target.value })}>
                      <option value="new">Brand New</option>
                      <option value="new_other">New (Other)</option>
                      <option value="open_box">Open Box</option>
                      <option value="very_good">Very Good</option>
                      <option value="used">Used</option>
                      <option value="parts">For Parts</option>
                    </select>
                  </Field>
                </div>
                <Field label="Features (one per line)"><textarea value={listing.features} onChange={(e) => setListing({ ...listing, features: e.target.value })} /></Field>
                <Field label="Keywords (optional)"><textarea value={listing.keywords} onChange={(e) => setListing({ ...listing, keywords: e.target.value })} /></Field>
                <Field label="Flaws or wear"><textarea value={listing.flaws} onChange={(e) => setListing({ ...listing, flaws: e.target.value })} /></Field>
                <Field label="What is included"><input value={listing.included} onChange={(e) => setListing({ ...listing, included: e.target.value })} /></Field>
                <Field label="Notes for the AI draft"><textarea value={listing.notes} onChange={(e) => setListing({ ...listing, notes: e.target.value })} /></Field>
                <div className="lf-acts">
                  <button className="lf-btn primary" disabled={busy || !listing.title.trim()}>Free draft</button>
                  <button type="button" className="lf-btn quiet" disabled={busy || !listing.title.trim()} onClick={() => run("listing-ai", { facts: listingFacts, notes: listing.notes, itemTitle: listing.title })}>Draft with AI</button>
                </div>
              </form>
            </>
          )}

          {tab === "vero" && (
            <>
              <h2 id="lf-current">VeRO checker</h2>
              <p className="lf-note">A screen for brand and risky words, not legal advice. An unknown brand is never called safe. Nothing is listed.</p>
              <form className="lf-form" onSubmit={(e) => { e.preventDefault(); run("vero", vero); }}>
                <div className="lf-row">
                  <Field label="Brand or term"><input value={vero.brandOrTerm} onChange={(e) => setVero({ ...vero, brandOrTerm: e.target.value })} /></Field>
                  <Field label="Listing title"><input value={vero.title} onChange={(e) => setVero({ ...vero, title: e.target.value })} /></Field>
                </div>
                <div className="lf-acts">
                  <button className="lf-btn primary" disabled={busy}>Check</button>
                  <button type="button" className="lf-btn quiet" disabled={busy} onClick={() => run("vero-ai", vero)}>Check with AI</button>
                </div>
              </form>
            </>
          )}

          {tab === "arbitrage" && (
            <>
              <h2 id="lf-current">Arbitrage scorer</h2>
              <p className="lf-note">Score a buy-here, sell-on-eBay idea from the cost and sold prices you saw. Asking prices do not count. Nothing is bought.</p>
              <form className="lf-form" onSubmit={(e) => { e.preventDefault(); run("arbitrage", { productName: arb.productName, sourcePrice: arb.sourcePrice, sourceShipping: arb.sourceShipping, soldPrices: parsePrices(arb.soldPrices), activeCount: arb.activeCount || undefined, postage: arb.postage, minMargin: Number(arb.minMargin) || 30, veroRisk: arb.veroRisk }); }}>
                <div className="lf-row">
                  <Field label="Product"><input value={arb.productName} onChange={(e) => setArb({ ...arb, productName: e.target.value })} /></Field>
                  <Field label="Source cost"><Num value={arb.sourcePrice} onChange={(v) => setArb({ ...arb, sourcePrice: v })} /></Field>
                  <Field label="Source shipping"><Num value={arb.sourceShipping} onChange={(v) => setArb({ ...arb, sourceShipping: v })} /></Field>
                  <Field label="Your postage to the buyer"><Num value={arb.postage} onChange={(v) => setArb({ ...arb, postage: v })} /></Field>
                  <Field label="Minimum margin %"><Num value={arb.minMargin} onChange={(v) => setArb({ ...arb, minMargin: v })} step="1" /></Field>
                  <Field label="VeRO risk">
                    <select value={arb.veroRisk} onChange={(e) => setArb({ ...arb, veroRisk: e.target.value })}>
                      <option>Low</option><option>Medium</option><option>High</option>
                    </select>
                  </Field>
                </div>
                <Field label="Sold prices you saw"><textarea value={arb.soldPrices} onChange={(e) => setArb({ ...arb, soldPrices: e.target.value })} required /></Field>
                <Field label="Active listings now (optional)"><Num value={arb.activeCount} onChange={(v) => setArb({ ...arb, activeCount: v })} step="1" /></Field>
                <div className="lf-acts">
                  <button className="lf-btn primary" disabled={busy}>Score this idea</button>
                </div>
              </form>
              <form className="lf-form" onSubmit={(e) => { e.preventDefault(); run("arbitrage-ai", { niche: arb.niche, minMargin: Number(arb.minMargin) || 30 }); }}>
                <p className="lf-note">Optional: ask the existing AI step for ideas to check. Every money figure is recomputed here. Confirm sold prices before buying anything.</p>
                <Field label="Niche"><input value={arb.niche} onChange={(e) => setArb({ ...arb, niche: e.target.value })} /></Field>
                <div className="lf-acts"><button className="lf-btn quiet" disabled={busy}>Ask for ideas to check</button></div>
              </form>
            </>
          )}

          {tab === "temu" && (
            <>
              <h2 id="lf-current">Temu calculator</h2>
              <p className="lf-note">Judges a Temu source against eBay sold prices you supply. Direct dropship is risky because of Temu's orange bags and slow shipping. Nothing is ordered.</p>
              <form className="lf-form" onSubmit={(e) => { e.preventDefault(); run("temu", { productName: temu.productName, temuPrice: temu.temuPrice, temuShipping: temu.temuShipping, soldPrices: parsePrices(temu.soldPrices), unitsSold90: temu.unitsSold90 || undefined, activeCount: temu.activeCount || undefined, postage: temu.postage, promotedRate: temu.promotedRate, veroRisk: temu.veroRisk }); }}>
                <div className="lf-row">
                  <Field label="Product"><input value={temu.productName} onChange={(e) => setTemu({ ...temu, productName: e.target.value })} /></Field>
                  <Field label="Temu price"><Num value={temu.temuPrice} onChange={(v) => setTemu({ ...temu, temuPrice: v })} /></Field>
                  <Field label="Temu shipping"><Num value={temu.temuShipping} onChange={(v) => setTemu({ ...temu, temuShipping: v })} /></Field>
                  <Field label="Postage to the buyer"><Num value={temu.postage} onChange={(v) => setTemu({ ...temu, postage: v })} /></Field>
                  <Field label="Sold in last 90 days"><Num value={temu.unitsSold90} onChange={(v) => setTemu({ ...temu, unitsSold90: v })} step="1" /></Field>
                  <Field label="Active listings now"><Num value={temu.activeCount} onChange={(v) => setTemu({ ...temu, activeCount: v })} step="1" /></Field>
                </div>
                <Field label="eBay sold prices"><textarea value={temu.soldPrices} onChange={(e) => setTemu({ ...temu, soldPrices: e.target.value })} required /></Field>
                <div className="lf-acts"><button className="lf-btn primary" disabled={busy}>Work out the deal</button></div>
              </form>
            </>
          )}

          {tab === "alibaba" && (
            <>
              <h2 id="lf-current">Alibaba calculator</h2>
              <p className="lf-note">Landed cost, fees and a verdict from a factory price and eBay sold prices. Freight without a quote uses a labelled assumption. Nothing is ordered.</p>
              <form className="lf-form" onSubmit={(e) => { e.preventDefault(); run("alibaba", { productName: ali.productName, factoryUnitPrice: ali.factoryUnitPrice, orderQuantity: ali.orderQuantity, shippingPreference: ali.shippingPreference, unitWeightKg: ali.unitWeightKg, freightPerUnit: ali.freightPerUnit || undefined, dutyPct: ali.dutyPct, soldPrices: parsePrices(ali.soldPrices), unitsSold90: ali.unitsSold90 || undefined, activeCount: ali.activeCount || undefined, postage: ali.postage, promotedRate: ali.promotedRate, veroRisk: ali.veroRisk }); }}>
                <div className="lf-row">
                  <Field label="Product"><input value={ali.productName} onChange={(e) => setAli({ ...ali, productName: e.target.value })} /></Field>
                  <Field label="Factory unit price"><Num value={ali.factoryUnitPrice} onChange={(v) => setAli({ ...ali, factoryUnitPrice: v })} /></Field>
                  <Field label="Batch size"><Num value={ali.orderQuantity} onChange={(v) => setAli({ ...ali, orderQuantity: v })} step="1" min="1" /></Field>
                  <Field label="Freight">
                    <select value={ali.shippingPreference} onChange={(e) => setAli({ ...ali, shippingPreference: e.target.value })}>
                      <option value="air">Air</option>
                      <option value="sea">Sea</option>
                    </select>
                  </Field>
                  <Field label="Weight each (kg)"><Num value={ali.unitWeightKg} onChange={(v) => setAli({ ...ali, unitWeightKg: v })} step="0.1" /></Field>
                  <Field label="Freight quote per unit (optional)"><Num value={ali.freightPerUnit} onChange={(v) => setAli({ ...ali, freightPerUnit: v })} /></Field>
                  <Field label="Duty %"><Num value={ali.dutyPct} onChange={(v) => setAli({ ...ali, dutyPct: v })} step="0.1" /></Field>
                </div>
                <Field label="eBay sold prices"><textarea value={ali.soldPrices} onChange={(e) => setAli({ ...ali, soldPrices: e.target.value })} required /></Field>
                <div className="lf-row">
                  <Field label="Sold in last 90 days"><Num value={ali.unitsSold90} onChange={(v) => setAli({ ...ali, unitsSold90: v })} step="1" /></Field>
                  <Field label="Active listings now"><Num value={ali.activeCount} onChange={(v) => setAli({ ...ali, activeCount: v })} step="1" /></Field>
                </div>
                <div className="lf-acts"><button className="lf-btn primary" disabled={busy}>Work out the batch</button></div>
              </form>
            </>
          )}

          {tab === "boxem" && (
            <>
              <h2 id="lf-current">Boxem ungating notes</h2>
              <p className="lf-warn">These are Listofa's research notes, not verified by Amazon. Nothing is sent to Seller Central and nothing is bought. Check approval in Seller Central yourself.</p>
              <form className="lf-form" onSubmit={(e) => { e.preventDefault(); run("boxem", { brand: boxem.brand }); }}>
                <div className="lf-row">
                  <Field label="Brand to look up"><input value={boxem.brand} onChange={(e) => setBoxem({ ...boxem, brand: e.target.value })} placeholder="Hasbro, Mattel…" /></Field>
                </div>
                <div className="lf-acts">
                  <button className="lf-btn primary" disabled={busy || !boxem.brand.trim()}>Look up this brand</button>
                  <button type="button" className="lf-btn quiet" disabled={busy} onClick={() => loadBrands()}>Show the brand list</button>
                </div>
              </form>
              <form className="lf-form" onSubmit={(e) => { e.preventDefault(); run("fba", { buyBoxPrice: boxem.buyBoxPrice, fbaFee: boxem.fbaFee || undefined, referralRate: boxem.referralRate, cogs: boxem.cogs, inboundShipping: boxem.inboundShipping }); }}>
                <h2 style={{ fontSize: 15 }}>FBA unit economics</h2>
                <div className="lf-row">
                  <Field label="Buy Box price"><Num value={boxem.buyBoxPrice} onChange={(v) => setBoxem({ ...boxem, buyBoxPrice: v })} /></Field>
                  <Field label="FBA fee (blank = estimate)"><Num value={boxem.fbaFee} onChange={(v) => setBoxem({ ...boxem, fbaFee: v })} /></Field>
                  <Field label="Referral %"><Num value={boxem.referralRate} onChange={(v) => setBoxem({ ...boxem, referralRate: v })} step="0.1" /></Field>
                  <Field label="Your cost"><Num value={boxem.cogs} onChange={(v) => setBoxem({ ...boxem, cogs: v })} /></Field>
                  <Field label="Inbound shipping"><Num value={boxem.inboundShipping} onChange={(v) => setBoxem({ ...boxem, inboundShipping: v })} /></Field>
                </div>
                <div className="lf-acts"><button className="lf-btn primary" disabled={busy}>Work out FBA profit</button></div>
              </form>
              {brands && brands.brands && tab === "boxem" && !result?.data?.known && result?.tool !== "boxem" && (
                <ul className="lf-list">{brands.brands.slice(0, 24).map((b) => <li key={b.brand}><button type="button" className="lf-link" onClick={() => { setBoxem({ ...boxem, brand: b.brand }); run("boxem", { brand: b.brand }); }}>{b.brand}</button> · {b.category} · {b.autoUngateEligible ? `auto-ungate notes, ${b.approvalOddsPercent}%` : "invoice usually needed"}</li>)}</ul>
              )}
            </>
          )}

          {tab === "pins" && (
            <>
              <h2 id="lf-current">Pin graphics</h2>
              <p className="lf-note">Makes Pinterest pin copy and a 1000×1500 graphic you can download. Nothing is posted to Pinterest.</p>
              <form className="lf-form" onSubmit={(e) => { e.preventDefault(); run("pin-copy", pinFacts); }}>
                <div className="lf-row">
                  <Field label="Item name"><input value={pin.productTitle} onChange={(e) => setPin({ ...pin, productTitle: e.target.value })} required /></Field>
                  <Field label="Brand"><input value={pin.brand} onChange={(e) => setPin({ ...pin, brand: e.target.value })} /></Field>
                  <Field label="Price"><Num value={pin.price} onChange={(v) => setPin({ ...pin, price: v })} /></Field>
                  <Field label="Compare / MSRP"><Num value={pin.comparePrice} onChange={(v) => setPin({ ...pin, comparePrice: v })} /></Field>
                  <Field label="Condition"><input value={pin.condition} onChange={(e) => setPin({ ...pin, condition: e.target.value })} /></Field>
                  <Field label="Category"><input value={pin.category} onChange={(e) => setPin({ ...pin, category: e.target.value })} /></Field>
                </div>
                <Field label="Key features (one per line)"><textarea value={pin.keyFeatures} onChange={(e) => setPin({ ...pin, keyFeatures: e.target.value })} /></Field>
                <Field label="Optional photo for the graphic"><input type="file" accept="image/jpeg,image/png,image/webp" onChange={(e) => onPinPhoto(e.target.files && e.target.files[0])} /></Field>
                <div className="lf-acts">
                  <button className="lf-btn primary" disabled={busy || !pin.productTitle.trim()}>Free pin copy</button>
                  <button type="button" className="lf-btn quiet" disabled={busy || !pin.productTitle.trim()} onClick={() => run("pin-copy-ai", pinFacts)}>Pin copy with AI</button>
                  <button type="button" className="lf-btn quiet" disabled={busy || !pin.productTitle.trim()} onClick={() => run("pin-svg", { ...pinFacts, imageDataUrl: pin.imageDataUrl, copy: copy || undefined })}>Make the graphic</button>
                </div>
              </form>
            </>
          )}

          {error && <p className="lf-err" role="alert">{error}</p>}
          {note && <p className="lf-warn">{note}</p>}
          {busy && <p className="lf-note">Working…</p>}
          <ResultPane result={result} svg={svg} />
        </section>
      </div>
    </>
  );
}

function ResultPane({ result, svg }) {
  if (!result) return null;
  const j = result.data || {};
  const p = j.profit;
  const c = j.comps;
  const listing = j.listing;
  const check = j.check;
  const vero = j.result && j.result.riskLevel ? j.result : null;
  const plan = j.known === true || j.known === false ? j : null;
  const fba = j.fba;
  const audit = j.fulfillmentAudit;
  const water = j.financialWaterfall;
  const copy = j.copy;
  const opps = j.opportunities;

  return (
    <div>
      {p && <Kpis items={[{ label: "Net profit", value: money(p.netProfit) }, { label: "Margin", value: `${p.marginPercent}%` }, { label: "ROI", value: `${p.roiPercent}%` }, { label: "Fees", value: money(p.totalFees) }]} />}
      {typeof j.maxBuyPrice === "number" && <Kpis items={[{ label: "Most you can pay and still hit your target", value: money(j.maxBuyPrice) }]} />}
      {c && c.ok && <Kpis items={[{ label: "Median sold", value: money(c.medianSoldComp) }, { label: "Fast sale", value: money(c.fastSalePrice) }, { label: "High profit", value: money(c.highProfitPrice) }, { label: "Sell-through", value: c.sellThroughPercent == null ? "—" : `${c.sellThroughPercent}%` }]} />}
      {j.ok && j.verdict && <Kpis items={[{ label: "Verdict", value: j.verdict }, { label: "Score", value: j.arbitrageScore ?? "—" }, { label: "Resale", value: money(j.resalePrice) }, { label: "Profit", value: money(j.profit && j.profit.netProfit) }]} />}
      {water && <Kpis items={[{ label: "Net profit / unit", value: money(water.netClearedProfit) }, { label: "Margin", value: `${water.marginPct}%` }, { label: "Break-even", value: money(water.breakEvenMinimumPrice) }, { label: "Verdict", value: audit && audit.verdict }]} />}
      {fba && <Kpis items={[{ label: "Net profit", value: money(fba.netProfit) }, { label: "Payout", value: money(fba.netPayout) }, { label: "FBA fee", value: money(fba.fbaFee) + (fba.fbaFeeEstimated ? " (estimate)" : "") }, { label: "Referral", value: money(fba.referralFee) }]} />}
      {vero && (
        <>
          <Kpis items={[{ label: "Risk", value: vero.riskLevel }]} />
          <p className="lf-note">{vero.reason}</p>
          {vero.policyAdvice && <p className="lf-note">{vero.policyAdvice}</p>}
          {vero.safeAlternatives && vero.safeAlternatives.length > 0 && <ul className="lf-list">{vero.safeAlternatives.map((s) => <li key={s}>{s}</li>)}</ul>}
        </>
      )}
      {plan && plan.known && (
        <>
          <p className="lf-note">{plan.brand} · {plan.category} · {plan.status}. {plan.note}</p>
          <ul className="lf-list">{(plan.tips || []).map((t) => <li key={t}>{t}</li>)}</ul>
          {(plan.distributors || []).map((d) => <p className="lf-note" key={d.name}>{d.name} ({d.moq}). {d.website}</p>)}
        </>
      )}
      {plan && plan.known === false && <p className="lf-note">{(plan.steps || []).join(" ")}</p>}
      {listing && (
        <>
          <p className="lf-note">eBay title ({(listing.ebay && listing.ebay.title || "").length}/80): {listing.ebay && listing.ebay.title}</p>
          {listing.amazon && <p className="lf-note">Amazon title: {listing.amazon.title}</p>}
          {check && <p className={check.ok ? "lf-note" : "lf-err"}>{check.ok ? "Limits check passed." : `Needs a fix: ${(check.checks || []).filter((x) => x.status === "FAIL").map((x) => x.message).join(" ")}`}</p>}
        </>
      )}
      {copy && (
        <>
          <p className="lf-note">{copy.pinTitle}</p>
          <ul className="lf-list">{(copy.headlineHooks || []).map((h) => <li key={h}>{h}</li>)}</ul>
          <p className="lf-note">{copy.pinDescription}</p>
        </>
      )}
      {opps && opps.length > 0 && <ul className="lf-list">{opps.map((o) => <li key={o.id || o.productName}>{o.productName} · {money(o.netProfit)} profit · {o.verdict} · {o.sourceSite}</li>)}</ul>}
      {audit && audit.temuPackagingAlert && <p className="lf-warn">{audit.temuPackagingAlert} {audit.shippingWindowDays} Suggested: {audit.recommendedInventoryModel}. {audit.verdictExplanation}</p>}
      {audit && audit.actionChecklist && <ul className="lf-list">{audit.actionChecklist.map((s) => <li key={s}>{s}</li>)}</ul>}
      {audit && audit.freightIsAssumption && <p className="lf-warn">Freight is an assumption, not a quote.</p>}
      {j.freightIsAssumption && <p className="lf-warn">Freight is an assumption of {money(j.freightPerUnit)} per unit, not a quote.</p>}
      {svg && (
        <>
          <img className="lf-pin" alt="Pin graphic preview" src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`} width="280" height="420" />
          <div className="lf-acts" style={{ marginTop: 10 }}>
            <button type="button" className="lf-btn primary" onClick={() => downloadText("listofa-pin.svg", svg, "image/svg+xml")}>Download SVG</button>
          </div>
        </>
      )}
      <pre className="lf-out" style={{ marginTop: 12 }}>{formatResult(j)}</pre>
    </div>
  );
}

function formatResult(j) {
  const skip = ["ok"];
  const out = { ...j };
  if (out.svg) out.svg = `[SVG ${out.svg.length} characters]`;
  skip.forEach((k) => { delete out[k]; });
  try { return JSON.stringify(out, null, 2); } catch { return String(j); }
}
