import { useEffect, useMemo, useState } from "react";
import Head from "next/head";
import { authedFetch, requireSession } from "../lib/clientAuth";

const START_FAVORITES = ["Walmart", "Target", "Lowe's", "Home Depot", "Best Buy", "Amazon", "eBay"];
const STORE_CHECKS = [
  { name: "GCX", href: "https://gcx.app/buy-gift-cards" },
  { name: "Raise", href: "https://www.raise.com/" },
  { name: "CardCash", href: "https://www.cardcash.com/" },
  { name: "Gift Card Granny", href: "https://www.giftcardgranny.com/" },
  { name: "Slickdeals", href: "https://slickdeals.net/" },
];
const panel = { background: "#111927", border: "1px solid #2a3950", borderRadius: 12, padding: 16, marginTop: 14 };
const field = { minHeight: 44, padding: "10px 12px", borderRadius: 8, background: "#0c121c", color: "#f1e9d6", border: "1px solid #53637a", fontSize: 16 };
const linkStyle = { color: "#e0a84a", textUnderlineOffset: 3 };
const money = (n) => Number.isFinite(Number(n)) ? `$${Number(n).toFixed(2)}` : "";
function postedLabel(days) { return Number.isFinite(days) ? `Posted ${days} ${days === 1 ? "day" : "days"} ago` : "Post date unavailable"; }

export default function GiftCardsPage() {
  const [data, setData] = useState(null);
  const [query, setQuery] = useState("");
  const [favorites, setFavorites] = useState(START_FAVORITES);
  const [spend, setSpend] = useState("");
  const [discount, setDiscount] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!requireSession()) return;
    try {
      const saved = JSON.parse(window.localStorage.getItem("boss_gift_card_favorites") || "null");
      if (Array.isArray(saved)) setFavorites(saved.filter((x) => typeof x === "string").slice(0, 30));
    } catch { /* The default favorites remain available. */ }
    authedFetch("/api/gift-cards")
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok || !body.ok) throw new Error(body.error || "Gift-card deals could not be loaded.");
        setData(body);
      })
      .catch((err) => setError(err.message || "Gift-card deals could not be loaded."))
      .finally(() => setLoading(false));
  }, []);

  const plainQuotes = (text) => text.replace(/[\u2018\u2019]/g, "'").toLowerCase();
  const filter = plainQuotes(query.trim());
  const visible = useMemo(() => {
    const matches = (deal) => !filter || plainQuotes(`${deal.brand || ""} ${deal.title || ""} ${deal.seller || ""}`).includes(filter);
    return {
      moneyOff: (data?.moneyOff || []).filter(matches),
      bonusCards: (data?.bonusCards || []).filter(matches),
      pointsOrCashback: (data?.pointsOrCashback || []).filter(matches),
      older: (data?.older || []).filter(matches),
    };
  }, [data, filter]);

  function toggleFavorite(brand) {
    const next = favorites.some((x) => x.toLowerCase() === brand.toLowerCase())
      ? favorites.filter((x) => x.toLowerCase() !== brand.toLowerCase())
      : [...favorites, brand].slice(-30);
    setFavorites(next);
    try { window.localStorage.setItem("boss_gift_card_favorites", JSON.stringify(next)); } catch { /* Page remains usable without storage. */ }
  }
  function chooseFavorite(brand) { setQuery(brand); }
  const savings = Number(spend) > 0 && Number(discount) > 0 && Number(discount) <= 100 ? Number(spend) * Number(discount) / 100 : 0;

  function DealCard({ deal, old = false }) {
    const bonus = deal.type === "bonus-card";
    const points = deal.type === "points-cashback";
    const valueLine = deal.needsPostCheck
      ? "Check the post"
      : deal.price != null && deal.faceValue != null
        ? `${money(deal.price)} for ${money(deal.faceValue)} value`
        : deal.fixedSavings != null
          ? `${money(deal.fixedSavings)} off${deal.minSpend != null ? ` · ${money(deal.minSpend)} minimum spend` : ""}`
          : deal.discountPercent != null
            ? `${deal.discountPercent}% off${deal.minSpend != null ? ` · ${money(deal.minSpend)} minimum spend` : ""}`
            : "Check the post";
    return <article key={deal.id} style={{ ...panel, marginTop: 10, padding: 14 }}>
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
        <div style={{ minWidth: 0, flex: "1 1 220px" }}>
          <h3 style={{ margin: "0 0 5px", fontSize: 16, overflowWrap: "anywhere" }}>{deal.brand || "Several brands"}</h3>
          <p style={{ margin: 0, color: "#d1d9e5", overflowWrap: "anywhere" }}>{deal.title}</p>
        </div>
        {deal.brand && <button type="button" onClick={() => toggleFavorite(deal.brand)} aria-label={`${favorites.some((x) => x.toLowerCase() === String(deal.brand).toLowerCase()) ? "Remove" : "Add"} ${deal.brand} favorite`} style={{ ...field, minHeight: 38, padding: "5px 9px", cursor: "pointer" }}>{favorites.some((x) => x.toLowerCase() === String(deal.brand).toLowerCase()) ? "★ Saved" : "☆ Favorite"}</button>}
      </div>
      <p style={{ margin: "9px 0 3px", color: bonus ? "#a8d8a8" : points ? "#b9c3ff" : "#e0a84a", fontWeight: 750 }}>
        {bonus ? `${deal.bonusAmount != null ? `${money(deal.bonusAmount)} in grocery savings` : "Bonus card"}${deal.bonusPercent != null ? ` · ${deal.bonusPercent}% bonus` : ""}` : points ? "Points or cash back · not a price discount" : valueLine}
      </p>
      {deal.type === "money-off" && !deal.needsPostCheck && deal.moneyOff != null && <p style={{ margin: "3px 0", color: "#aab6c7" }}>{money(deal.moneyOff)} under face value{deal.discountPercent != null ? ` · ${deal.discountPercent}% off` : ""}</p>}
      {deal.minSpend != null && (bonus || deal.discountPercent == null) && <p style={{ margin: "3px 0", color: "#aab6c7" }}>Minimum spend: {money(deal.minSpend)}</p>}
      <p style={{ margin: "5px 0", color: "#aab6c7", fontSize: 13 }}>
        {deal.seller ? `Seller: ${deal.seller} · ` : ""}{postedLabel(deal.ageDays)}
        {deal.expiresAt ? ` · Expires ${new Date(deal.expiresAt).toLocaleDateString()}` : ""}
        {deal.promoCode ? ` · Code: ${deal.promoCode}` : ""}{deal.soldOut ? " · SOLD OUT — not a live deal" : ""}{old && deal.expired ? " · Expired" : ""}
      </p>
      {deal.url && <a href={deal.url} target="_blank" rel="noopener noreferrer" style={linkStyle}>Source: {deal.sourceName || "Deal source"} · Open original post →</a>}
      {!deal.url && <span style={{ color: "#aab6c7", fontSize: 13 }}>Source: {deal.sourceName || "Deal source"} · Post link unavailable</span>}
    </article>;
  }

  return <main style={{ minHeight: "100vh", background: "#0c121c", color: "#f1e9d6", font: "15px/1.5 system-ui", padding: "18px max(12px, calc((100vw - 960px) / 2))" }}>
    <Head><title>Gift Card Deals · Boss Listers</title><meta name="viewport" content="width=device-width, initial-scale=1" /></Head>
    <header style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
      <div><h1 style={{ margin: 0, fontSize: 25 }}>Gift Card Deals</h1><p style={{ margin: "4px 0", color: "#aab6c7" }}>Find real discounts to lower your stock-buying costs. Compare only—no purchases, store logins, or card details.</p></div>
      <nav aria-label="Related pages" style={{ display: "flex", gap: 14, flexWrap: "wrap" }}><a href="/stock" style={linkStyle}>Stock</a><a href="/sourcing" style={linkStyle}>Sourcing Finder</a></nav>
    </header>

    <section style={panel} aria-label="Gift card safety tips"><strong>Stay safe</strong><ul style={{ margin: "6px 0 0", paddingLeft: 20, color: "#c9d2e0" }}><li>Buy from the store or a known seller.</li><li>Check the balance right away.</li><li>Nobody real asks to be paid in gift cards.</li></ul></section>

    <section style={panel} aria-label="Find by brand">
      <label htmlFor="gift-card-search" style={{ display: "block", fontWeight: 700, marginBottom: 7 }}>Search by brand</label>
      <input id="gift-card-search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Try Walmart, Lowe's, or Amazon" style={{ ...field, width: "100%" }} />
      <div style={{ display: "flex", gap: 7, flexWrap: "wrap", marginTop: 10 }} aria-label="Favorite brands">{favorites.map((brand) => <button key={brand} type="button" onClick={() => chooseFavorite(brand)} style={{ ...field, minHeight: 36, padding: "5px 10px", fontSize: 14 }}>{brand}</button>)}</div>
      <p style={{ margin: "6px 0 0", color: "#aab6c7", fontSize: 12 }}>Favorites stay in this browser only.</p>
    </section>

    <section style={panel} aria-label="Savings calculator">
      <h2 style={{ fontSize: 17, margin: "0 0 9px" }}>Quick savings calculator</h2>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 180px), 1fr))", gap: 9 }}>
        <label>Planned spend ($)<input inputMode="decimal" type="number" min="0" step="0.01" value={spend} onChange={(event) => setSpend(event.target.value)} style={{ ...field, display: "block", width: "100%", marginTop: 5 }} /></label>
        <label>Discount (%)<input inputMode="decimal" type="number" min="0" max="100" step="0.1" value={discount} onChange={(event) => setDiscount(event.target.value)} style={{ ...field, display: "block", width: "100%", marginTop: 5 }} /></label>
      </div>
      <p role="status" style={{ color: "#a8d8a8", fontWeight: 700, marginBottom: 0 }}>Estimated savings: {money(savings)} <span style={{ color: "#aab6c7", fontWeight: 400 }}>· calculation only; no fees or terms included</span></p>
    </section>

    <section style={panel} aria-label="Feed status">
      <h2 style={{ fontSize: 17, margin: "0 0 7px" }}>Free deal feeds</h2>
      {loading && <p>Checking saved feed results…</p>}
      {error && <p role="alert" style={{ color: "#ff9b87" }}>{error}</p>}
      {(data?.feeds || []).map((feed) => <p key={feed.id} style={{ margin: "5px 0", color: feed.status === "ok" ? "#a8d8a8" : "#ffb49d", overflowWrap: "anywhere" }}>
        <b>{feed.label}:</b> {feed.status === "ok" ? `${feed.dealCount} deal posts · last checked ${feed.checkedAt ? new Date(feed.checkedAt).toLocaleString() : "time unavailable"}` : `Feed failed${feed.error ? ` (${feed.error})` : ""}.`}
        {feed.lastGoodAt && feed.status !== "ok" ? ` Showing last good results from ${new Date(feed.lastGoodAt).toLocaleString()}.` : ""}
      </p>)}
      <p style={{ margin: "7px 0 0", color: "#aab6c7", fontSize: 12 }}>Feeds are refreshed at most once every six hours per source. Last good results are kept if a feed fails.</p>
    </section>

    <section style={{ marginTop: 20 }} aria-label="Money off gift card deals"><h2 style={{ margin: "0 0 5px", fontSize: 20 }}>Money off now · best discounts first</h2><p style={{ color: "#aab6c7", margin: 0 }}>Prices are as posted. Check the post and verify the price before buying.</p>
      {visible.moneyOff.map((deal) => <DealCard key={deal.id} deal={deal} />)}
      {!visible.moneyOff.length && !loading && <p style={{ color: "#aab6c7" }}>{filter ? "No current money-off deals match that brand." : "No current money-off deals in the saved feeds."}</p>}
    </section>
    <section style={{ marginTop: 20 }} aria-label="Bonus gift cards"><h2 style={{ fontSize: 18 }}>Bonus cards · kept separate</h2>{visible.bonusCards.map((deal) => <DealCard key={deal.id} deal={deal} />)}{!visible.bonusCards.length && <p style={{ color: "#aab6c7" }}>No bonus-card deals in the current results.</p>}</section>
    <section style={{ marginTop: 20 }} aria-label="Points and cash back deals"><h2 style={{ fontSize: 18 }}>Points or cash back · not a price discount</h2>{visible.pointsOrCashback.map((deal) => <DealCard key={deal.id} deal={deal} />)}{!visible.pointsOrCashback.length && <p style={{ color: "#aab6c7" }}>No points or cash-back offers in the current results.</p>}</section>
    <details style={{ ...panel, marginTop: 20 }}><summary style={{ cursor: "pointer", fontWeight: 700 }}>Older or expired posts ({visible.older.length})</summary>{visible.older.map((deal) => <DealCard key={deal.id} deal={deal} old />)}{!visible.older.length && <p style={{ color: "#aab6c7" }}>Nothing older than 14 days or past its stated expiry.</p>}</details>

    <section style={{ ...panel, marginBottom: 12 }} aria-label="Manual gift-card marketplaces"><h2 style={{ fontSize: 17, margin: "0 0 4px" }}>Other places to check yourself</h2><p style={{ color: "#aab6c7", margin: "0 0 8px" }}>These stores are not checked automatically.</p><div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>{STORE_CHECKS.map((store) => <span key={store.name}><a href={store.href} target="_blank" rel="noopener noreferrer" style={linkStyle}>Check this store</a> <small>{store.name} · not checked automatically</small></span>)}</div></section>
    <section style={{ ...panel, marginBottom: 28 }} aria-label="Store rules for resellers"><strong>Before buying stock to resell</strong><p style={{ color: "#c9d2e0", margin: "5px 0 0" }}>Target Circle terms exclude resellers, and Walmart may refuse sales to resellers. Check each store’s current terms before buying.</p></section>
  </main>;
}
