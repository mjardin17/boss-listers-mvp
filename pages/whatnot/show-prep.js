import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { authedFetch, requireSession } from "../../lib/clientAuth";

function localDate() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export default function WhatnotShowPrepPage() {
  const [items, setItems] = useState([]);
  const [shows, setShows] = useState([]);
  const [showId, setShowId] = useState("");
  const [showDate, setShowDate] = useState(localDate());
  const [order, setOrder] = useState([]);
  const [busy, setBusy] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function load() {
    setBusy(true); setError("");
    try {
      if (!requireSession()) throw new Error("Sign in to prepare a Whatnot show.");
      const response = await authedFetch("/api/whatnot/show-prep");
      const data = await response.json();
      if (!data.ok) throw new Error(data.error || "Could not load show prep.");
      setItems(data.items || []); setShows(data.shows || []);
      setOrder((data.items || []).map((item) => item.sku));
      setShowId((current) => current || data.shows?.[0]?.id || "");
    } catch (cause) { setError(cause.message || "Could not load show prep."); }
    finally { setBusy(false); }
  }
  useEffect(() => { load(); }, []);

  const orderedItems = useMemo(() => {
    const bySku = new Map(items.map((item) => [item.sku, item]));
    return order.map((sku) => bySku.get(sku)).filter(Boolean);
  }, [items, order]);

  function move(index, delta) {
    setOrder((current) => {
      const next = [...current]; const target = index + delta;
      if (target < 0 || target >= next.length) return current;
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  }

  async function saveRunOrder() {
    setSaving(true); setError(""); setNotice("");
    try {
      const response = await authedFetch("/api/whatnot/show-prep", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ showId, showDate, skus: order }),
      });
      const data = await response.json();
      if (!data.ok) throw new Error(data.error || "Could not save the run order.");
      setNotice(`Saved ${data.runOrder.length} items for ${data.showTitle}. Drafts remain drafts; no product was put into a Whatnot show.`);
    } catch (cause) { setError(cause.message || "Could not save the run order."); }
    finally { setSaving(false); }
  }

  return (
    <main className="app-shell" style={{ maxWidth: 980, margin: "0 auto", padding: 24 }}>
      <header style={{ display: "flex", justifyContent: "space-between", gap: 16, alignItems: "center", flexWrap: "wrap" }}>
        <div><p className="eyebrow">Whatnot</p><h1>Show Prep</h1><p className="panel-sub">Choose strong on-hand items, review sold-price bid references, and save tonight’s run order.</p></div>
        <nav><Link className="nav-link" href="/connected-accounts">Connected Accounts</Link> <Link className="nav-link" href="/">Dashboard</Link></nav>
      </header>
      {error && <p role="alert" style={{ color: "#b91c1c" }}>{error}</p>}
      {notice && <p role="status" style={{ color: "#166534" }}>{notice}</p>}
      {busy ? <p>Loading inventory, sold prices, followers, and scheduled shows…</p> : error ? <p>Check Whatnot in Connected Accounts, then try again.</p> : (
        <>
          <section className="panel" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(220px,1fr))", gap: 12, padding: 16, margin: "16px 0" }}>
            <label style={{ display: "grid", gap: 6 }}>Scheduled Whatnot show
              <select value={showId} onChange={(event) => setShowId(event.target.value)}>
                <option value="">Select a scheduled show</option>
                {shows.map((show) => <option key={show.id} value={show.id}>{show.title}{show.scheduledStartAt ? ` · ${new Date(show.scheduledStartAt).toLocaleString()}` : ""}</option>)}
              </select>
            </label>
            <label style={{ display: "grid", gap: 6 }}>Show date
              <input type="date" value={showDate} onChange={(event) => setShowDate(event.target.value)} />
            </label>
            <div style={{ alignSelf: "end" }}><button type="button" onClick={load} disabled={busy}>Refresh candidates</button></div>
          </section>
          <p>Ranking uses paid unit sales from the last 90 days, listings at least 30 days old, and active item followers. Starting bids use the SKU’s median recorded sold price; missing sold-price evidence stays blank, never invented.</p>
          {orderedItems.length === 0 ? <p>No eligible on-hand items were found.</p> : (
            <ol style={{ display: "grid", gap: 10, paddingLeft: 28 }}>
              {orderedItems.map((item, index) => (
                <li key={item.sku} className="panel" style={{ padding: 14 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "start" }}>
                    <div>
                      <strong>{item.title}</strong> <small>SKU {item.sku}</small>
                      <div style={{ marginTop: 6 }}>On hand {item.quantity} · {item.listed ? `listed ${item.daysListed} days` : "not currently listed"} · paid sales (90 days) {item.saleCount90d} · followers {item.followerCount}</div>
                      <div>Suggested starting bid: {item.suggestedStartingBid == null ? "No sold-price history; set manually" : `$${Number(item.suggestedStartingBid).toFixed(2)}`} {item.soldPriceMedian != null ? "(median sold price)" : ""}</div>
                      {!!item.signals?.length && <small>{item.signals.join(" · ")}</small>}
                    </div>
                    <div style={{ display: "flex", gap: 6 }}>
                      <button type="button" disabled={index === 0} aria-label={`Move ${item.title} up`} onClick={() => move(index, -1)}>↑</button>
                      <button type="button" disabled={index === orderedItems.length - 1} aria-label={`Move ${item.title} down`} onClick={() => move(index, 1)}>↓</button>
                    </div>
                  </div>
                </li>
              ))}
            </ol>
          )}
          <button type="button" disabled={saving || !showId || orderedItems.length === 0} onClick={saveRunOrder} style={{ marginTop: 12 }}>{saving ? "Saving…" : "Save show run order"}</button>
          <p style={{ fontSize: 13, color: "#4b5563" }}>Safety: this page only saves a Boss Listers run order. It never publishes drafts, changes a Whatnot show, or exposes buyer details. After a scheduled show ends, the regular stock-sync pass reconciles on-hand counts back to Whatnot, eBay, and Shopify.</p>
        </>
      )}
    </main>
  );
}
