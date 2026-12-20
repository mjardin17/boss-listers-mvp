import { useEffect, useState } from "react";
import Link from "next/link";
import { requireSession, authedFetch } from "../lib/clientAuth";
import { LIVE_CONFIRM } from "../lib/liveConfirm";
import { buildCard, trimTitle, SITES } from "../lib/postCards";

const STATE = {
  ready: { label: "Ready", bg: "#DCFCE7", fg: "#166534" },
  fix: { label: "Fix item", bg: "#FEF3C7", fg: "#92400E" },
  needs_you: { label: "Needs you", bg: "#FEE2E2", fg: "#991B1B" },
  manual: { label: "Manual", bg: "#E5E7EB", fg: "#374151" },
};

function resultLine(r) {
  if (!r) return "";
  if (r.success) return r.url ? `Posted: ${r.url}` : `Posted (id ${r.listingId || "unknown"})`;
  if (r.dryRun) return "Preview only, nothing was posted";
  return r.error || r.note || "Not posted";
}

function SiteChip({ site, result }) {
  const s = STATE[site.state];
  return (
    <div style={{ padding: "8px 10px", borderRadius: 8, background: s.bg, color: s.fg, minWidth: 150, flex: "1 1 150px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
        <strong>{site.label}</strong>
        <span style={{ fontSize: 12, fontWeight: 600 }}>{s.label}</span>
      </div>
      {(site.reason || result) && (
        <div style={{ fontSize: 12, marginTop: 4, overflowWrap: "anywhere" }}>{result ? resultLine(result) : site.reason}</div>
      )}
    </div>
  );
}

export default function CardsPage() {
  const [items, setItems] = useState([]);
  const [accounts, setAccounts] = useState([]);
  const [showAll, setShowAll] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [results, setResults] = useState({});

  useEffect(() => {
    if (!requireSession()) return;
    load();
  }, []);

  async function load() {
    setLoading(true);
    setError("");
    try {
      const [inv, ch] = await Promise.all([authedFetch("/api/inventory"), authedFetch("/api/channels/status")]);
      const invData = await inv.json().catch(() => ({}));
      const chData = await ch.json().catch(() => ({}));
      if (!inv.ok || !invData.ok) throw new Error(invData.error || "Could not load inventory");
      setItems(Array.isArray(invData.products) ? invData.products : []);
      setAccounts(Array.isArray(chData.accounts) ? chData.accounts : []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  async function post(card, live) {
    if (!card.readyPlatforms.length) return;
    if (live && !window.confirm(`Post "${card.title}" LIVE to ${card.readyPlatforms.join(", ")}? Buyers will see it and it can sell.`)) return;
    setBusy(card.sku + (live ? ":live" : ":dry"));
    setError("");
    try {
      const res = await authedFetch("/api/inventory/post-to-platforms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ productSKU: card.sku, platforms: card.readyPlatforms, ...(live ? { confirmLive: LIVE_CONFIRM } : {}) }),
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || "Posting failed");
      setResults((prev) => ({ ...prev, [card.sku]: data.results || {} }));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy("");
    }
  }

  const visible = items.filter((p) => showAll || p.published !== true);
  const cards = visible.map((p) => ({ item: p, card: buildCard(p, accounts) }));

  return (
    <div className="app-shell">
      <header className="topbar">
        <div>
          <p className="eyebrow">Boss Listers</p>
          <h1>Approval cards</h1>
        </div>
        <nav>
          <Link className="nav-link" href="/capture">Capture</Link>
          <Link className="nav-link" href="/inventory">Inventory</Link>
          <Link className="nav-link" href="/channels">Channels</Link>
          <Link className="nav-link" href="/post">Post one item</Link>
        </nav>
      </header>

      <p style={{ margin: "0 0 16px" }}>
        Each card shows one item and all {SITES.length} sites. Green sites are connected and ready, so one tap posts to every green site.
        Anything marked Needs you can only be fixed in that site&apos;s own account. Nothing goes live without your confirm.
      </p>

      <label style={{ display: "inline-flex", gap: 8, marginBottom: 16 }}>
        <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} />
        Also show items already posted
      </label>

      {error && <div style={{ padding: 16, background: "#FEE2E2", color: "#DC2626", borderRadius: 8, marginBottom: 16 }}>{error}</div>}
      {loading && <p>Loading your items and sites…</p>}
      {!loading && cards.length === 0 && (
        <p>No items waiting. <Link href="/capture">Take photos</Link> or <Link href="/inventory/add-product">add a product</Link>.</p>
      )}

      {cards.map(({ item, card }) => {
        const res = results[card.sku] || {};
        const tooLong = card.sites.find((s) => s.trimTo);
        return (
          <section key={card.sku} className="panel" style={{ padding: 16, marginBottom: 20 }}>
            <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
              {item.image_url ? (
                <img src={item.image_url} alt={card.title || card.sku} style={{ width: 120, height: 120, objectFit: "cover", borderRadius: 8 }} />
              ) : (
                <div style={{ width: 120, height: 120, borderRadius: 8, background: "#E5E7EB", display: "grid", placeItems: "center", fontSize: 12 }}>No photo</div>
              )}
              <div style={{ flex: "1 1 240px", minWidth: 0 }}>
                <h2 style={{ margin: 0, overflowWrap: "anywhere" }}>{card.title || card.sku}</h2>
                <p style={{ margin: "4px 0" }}>
                  <strong>${card.price.toFixed(2)}</strong> · {item.condition || "condition not set"} · {card.sku}
                </p>
                {card.problems.length > 0 && <p style={{ color: "#92400E", margin: "4px 0" }}>To fix: {card.problems.join(", ")}.</p>}
                {tooLong && <p style={{ margin: "4px 0", fontSize: 13 }}>Shorter title for {tooLong.label}: {trimTitle(card.title, tooLong.trimTo)}</p>}
                <Link href={`/inventory/add-product?sku=${encodeURIComponent(card.sku)}`}>Edit item</Link>
              </div>
            </div>

            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, margin: "16px 0" }}>
              {card.sites.map((s) => <SiteChip key={s.id} site={s} result={s.state === "ready" ? res[SITES.find((x) => x.id === s.id).poster] : null} />)}
            </div>

            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <button className="btn" disabled={!card.readyPlatforms.length || !!busy} onClick={() => post(card, false)}>
                {busy === card.sku + ":dry" ? "Previewing…" : "Preview (nothing posts)"}
              </button>
              <button className="btn btn-primary" disabled={!card.readyPlatforms.length || !!busy} onClick={() => post(card, true)}>
                {busy === card.sku + ":live" ? "Posting…" : `Approve and post to ${card.readyPlatforms.length} ready site${card.readyPlatforms.length === 1 ? "" : "s"}`}
              </button>
              {!card.readyPlatforms.length && <span style={{ fontSize: 13 }}>No site is ready for this item yet.</span>}
            </div>
          </section>
        );
      })}
    </div>
  );
}
