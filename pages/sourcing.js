import { useEffect, useState } from "react";
import Head from "next/head";
import { authedFetch, requireSession } from "../lib/clientAuth";

const money = (v) => v != null && v !== "" && Number.isFinite(Number(v)) ? `$${Number(v).toFixed(2)}` : "Unavailable";
const box = { background: "#111927", border: "1px solid #2a3950", borderRadius: 12, padding: 16, marginTop: 12 };
const button = { background: "#e0a84a", color: "#1b1407", border: 0, borderRadius: 8, padding: "9px 12px", fontWeight: 700, cursor: "pointer" };
const quiet = { ...button, background: "transparent", color: "#e8c47b", border: "1px solid #53637a" };

export default function SourcingPage() {
  const [ready, setReady] = useState(false);
  const [query, setQuery] = useState("");
  const [trends, setTrends] = useState([]);
  const [offers, setOffers] = useState([]);
  const [soldComps, setSoldComps] = useState(null);
  const [buyList, setBuyList] = useState([]);
  const [loadingTrends, setLoadingTrends] = useState(false);
  const [searching, setSearching] = useState(false);
  const [adding, setAdding] = useState("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");

  useEffect(() => {
    if (!requireSession()) return;
    setReady(true);
    const initial = new URLSearchParams(window.location.search).get("q") || "";
    if (initial) setQuery(initial.slice(0, 160));
    loadTrends();
    loadBuyList();
    if (initial) findSources(initial);
  }, []);

  async function loadTrends() {
    setLoadingTrends(true); setError("");
    try {
      const response = await authedFetch("/api/sourcing?mode=trends");
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || "Trend scan failed.");
      setTrends(data.items || []); setNote(data.note || "");
    } catch (err) { setError(err.message || "Trend scan failed."); }
    finally { setLoadingTrends(false); }
  }

  async function loadBuyList() {
    try { const response = await authedFetch("/api/sourcing?mode=buylist"); const data = await response.json(); if (data.ok) setBuyList(data.items || []); }
    catch { /* The scan and search remain usable if the saved list is unavailable. */ }
  }

  async function findSources(value = query) {
    const q = String(value || "").trim(); if (q.length < 2) return;
    setQuery(q); setSearching(true); setError(""); setOffers([]); setSoldComps(null);
    try {
      const response = await authedFetch("/api/sourcing", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "search", query: q }) });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || "Source search failed.");
      setOffers(data.offers || []); setSoldComps(data.soldComps || null); setNote(data.note || "");
    } catch (err) { setError(err.message || "Source search failed."); }
    finally { setSearching(false); }
  }

  async function addToBuyList(item) {
    const key = `${item.title}|${item.sourceUrl || ""}`;
    setAdding(key); setError(""); setNote("");
    try {
      const response = await authedFetch("/api/sourcing", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "add", item }) });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || "Could not save to buy list.");
      if (!data.duplicate) setBuyList((current) => [data.item, ...current.filter((x) => x.id !== data.item.id)]);
      setNote(data.duplicate ? "That source is already on your buy list." : "Added to your buy list. Nothing was purchased.");
    } catch (err) { setError(err.message || "Could not save to buy list."); }
    finally { setAdding(""); }
  }

  if (!ready) return null;
  return <main style={{ minHeight: "100vh", background: "#0c121c", color: "#f1e9d6", font: "15px/1.5 system-ui", padding: "22px max(16px, calc((100vw - 1040px)/2))" }}>
    <Head><title>Sourcing Finder · Boss Listers</title></Head>
    <header style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: 12, alignItems: "center" }}><div><h1 style={{ margin: 0 }}>Sourcing Finder</h1><p style={{ color: "#aab6c7", marginTop: 5 }}>Rank real sales and free trend signals, compare observed source offers, and save ideas for later.</p></div><div style={{ display: "flex", gap: 14, flexWrap: "wrap" }}><a href="/gift-cards" style={{ color: "#e0a84a" }}>Gift Card Deals →</a><a href="/research" style={{ color: "#e0a84a" }}>Product finder →</a></div></header>
    <section style={box} aria-label="Cheapest-source search"><h2 style={{ marginTop: 0 }}>Find a source</h2><form onSubmit={(event) => { event.preventDefault(); findSources(); }} style={{ display: "flex", flexWrap: "wrap", gap: 8 }}><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Find me cheap…" maxLength={160} aria-label="Item to source" style={{ flex: "1 1 300px", minHeight: 42, padding: 10, borderRadius: 8, background: "#0c121c", color: "#f1e9d6", border: "1px solid #53637a" }} /><button style={button} disabled={searching}>{searching ? "Searching…" : "Search sources"}</button></form>{soldComps&&<p>Verified sold comps: {soldComps.count} · median {money(soldComps.median)} · {soldComps.provider}</p>}{note&&<p role="status" style={{ color: "#aab6c7" }}>{note}</p>}{offers.map((offer, index) => <article key={`${offer.url}-${index}`} style={{ ...box, marginTop: 10 }}><h3 style={{ margin: "0 0 6px" }}>{offer.title}</h3><p style={{ margin: "4px 0" }}><b>{offer.source}</b> · Price: {money(offer.price)} · Shipping: {offer.shippingCost == null ? "not shown—check seller" : offer.shippingCost === 0 ? "free" : money(offer.shippingCost)} · Landed: {money(offer.landedCost)}</p>{(offer.priceEvidence||offer.shippingEvidence||offer.shippingNote)&&<p style={{ color: "#aab6c7", margin: "4px 0" }}>{offer.priceEvidence||""}{offer.shippingEvidence ? ` · ${offer.shippingEvidence}` : ""}{offer.shippingNote ? ` · ${offer.shippingNote}` : ""}</p>}<p style={{ margin: "4px 0" }}>Estimated eBay profit: <b>{offer.estimatedProfit ? money(offer.estimatedProfit.netProfit) : "Unavailable until sold comps and source shipping are verified"}</b>{offer.estimatedProfit ? ` · eBay fees ${money(offer.estimatedProfit.ebayFees)} · ROI ${offer.estimatedProfit.roiPercent}%` : ""}</p>{offer.estimatedProfit&&<p style={{ color: "#aab6c7", margin: "4px 0" }}>{offer.estimatedProfit.note}</p>}<div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 8 }}><a href={offer.url} target="_blank" rel="noreferrer" style={{ color: "#e0a84a", padding: 8 }}>Open source →</a><button style={quiet} disabled={Boolean(adding)} onClick={() => addToBuyList({ title: query, source: offer.source, sourceUrl: offer.url, price: offer.price, shippingCost: offer.shippingCost, soldMedian: soldComps?.median, estimatedProfit: offer.estimatedProfit?.netProfit })}>{adding === `${query}|${offer.url}` ? "Saving…" : "Add to buy list"}</button></div></article>)}{!searching&&offers.length===0&&query.length>1&&<p style={{ color: "#aab6c7" }}>No source results yet. A search result without a confirmed price is shown as unavailable rather than guessed.</p>}</section>
    <section style={box} aria-label="Rising items"><div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 10, alignItems: "center" }}><div><h2 style={{ margin: 0 }}>Rising items</h2><p style={{ color: "#aab6c7", margin: "5px 0" }}>Your recent eBay order history + verified sold comps + Google Trends daily RSS.</p></div><button style={quiet} disabled={loadingTrends} onClick={loadTrends}>{loadingTrends ? "Scanning…" : "Refresh scan"}</button></div>{loadingTrends&&!trends.length&&<p>Checking trend signals and sold comps…</p>}{trends.map((item) => <article key={item.title} style={{ ...box, marginTop: 10 }}><div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}><h3 style={{ margin: 0 }}>#{item.rank} {item.title}</h3><b>Signal score {item.trendScore}</b></div><p style={{ margin: "5px 0", color: "#aab6c7" }}>{item.googleTrend ? `Google trending${item.googleTrend.traffic ? ` · ${item.googleTrend.traffic} searches` : ""}` : "No Google daily trend match"} · Your eBay sold units: {item.recentSold} last 30d vs {item.previousSold} prior 30d {item.salesGrowth > 0 ? `(up ${item.salesGrowth})` : ""}</p><p style={{ margin: "5px 0" }}>{item.soldComps ? `Verified sold comps: ${item.soldComps.count} · median ${money(item.soldComps.median)} · ${item.soldComps.provider}` : "Verified sold-comps price unavailable; no price or profit has been inferred."}</p><div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}><button style={button} onClick={() => findSources(item.title)}>Find cheapest source</button><button style={quiet} disabled={Boolean(adding)} onClick={() => addToBuyList({ title: item.title, source: "Trend candidate", soldMedian: item.soldComps?.median })}>{adding === `${item.title}|` ? "Saving…" : "Add to buy list"}</button></div></article>)}{!loadingTrends&&!trends.length&&<p>No matching trend or recent eBay sale signals were found. Re-run after new sales or when the free trend feed is available.</p>}</section>
    <section style={box} aria-label="Buy list"><h2 style={{ marginTop: 0 }}>Buy list</h2><p style={{ color: "#aab6c7" }}>Saved ideas only. Boss Listers never purchases automatically.</p>{buyList.length?buyList.map((item)=><article key={item.id} style={{ borderTop: "1px solid #2a3950", padding: "10px 0" }}><b>{item.title}</b><p style={{ margin: "4px 0", color: "#aab6c7" }}>{item.source} · {item.price == null ? "price not confirmed" : money(item.price)} · shipping {item.shippingCost == null ? "not shown" : money(item.shippingCost)}{item.soldMedian == null ? "" : ` · sold median ${money(item.soldMedian)}`}</p>{item.sourceUrl&&<a href={item.sourceUrl} target="_blank" rel="noreferrer" style={{ color: "#e0a84a" }}>Open source →</a>}</article>):<p>No saved sourcing ideas yet.</p>}</section>
    {error&&<p role="alert" style={{ color: "#ff9b87" }}>{error}</p>}
  </main>;
}
