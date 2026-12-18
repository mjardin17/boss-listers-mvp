import Head from "next/head";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { authedFetch, requireSession } from "../lib/clientAuth";

const STATUS = { done: "Done", waiting: "Waiting", failed: "Failed", not_connected: "Not connected" };
const COLORS = { done: "#059669", waiting: "#b45309", failed: "#b91c1c", not_connected: "#6b7280" };

export default function ItemTimelinePage() {
  const [items, setItems] = useState([]);
  const [open, setOpen] = useState({});
  const [ready, setReady] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState("");
  const [sku, setSku] = useState("");

  const load = useCallback(async (filter = sku) => {
    setLoading(true); setError("");
    try {
      const query = filter ? `?sku=${encodeURIComponent(filter)}` : "";
      const response = await authedFetch(`/api/item-timeline${query}`);
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || "Could not load item timeline.");
      setItems(data.items || []);
    } catch (err) { setError(err instanceof Error ? err.message : "Could not load item timeline."); }
    finally { setLoading(false); }
  }, [sku]);

  useEffect(() => { if (requireSession()) { setReady(true); void load(new URLSearchParams(window.location.search).get("sku") || ""); } }, []);

  async function retry(item, step) {
    const key = `${item.id}:${step.key}`;
    setBusy(key); setError(""); setNotice("");
    try {
      const response = await authedFetch("/api/item-timeline/retry", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ followerId: item.id, stepKey: step.key, confirm: "PUBLISH_LIVE" }) });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || "Approved retry failed.");
      setNotice(`${step.label}: ${data.item?.steps?.find((row) => row.key === step.key)?.status || "checked"}.`);
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : "Approved retry failed."); }
    finally { setBusy(""); }
  }

  if (!ready) return null;
  return <main className="app-shell" style={{ maxWidth: 1000 }}><Head><title>Item Timeline · Boss Listers</title></Head>
    <header className="topbar"><div><p className="eyebrow">Boss Listers</p><h1>Item Timeline</h1><p className="muted">One line per owner-approved live item. Expand it to see each store, video, social, and feed step.</p></div><nav><Link className="nav-link" href="/post-checker">Post checker</Link></nav></header>
    <div style={{ display: "flex", gap: 8, margin: "18px 0" }}><input aria-label="Filter by SKU" value={sku} onChange={(event) => setSku(event.target.value)} placeholder="Filter by SKU (optional)" style={{ flex: 1, padding: 10, border: "1px solid #aaa", borderRadius: 6 }} /><button type="button" onClick={() => void load(sku)} disabled={loading}>{loading ? "Loading…" : "Filter / refresh"}</button></div>
    {error && <p role="alert" style={{ color: "#b91c1c" }}>{error}</p>}{notice && <p role="status">{notice}</p>}
    {!loading && items.length === 0 && <p>No owner-approved live items are being followed.</p>}
    <div style={{ borderTop: "1px solid #ddd" }}>
      {items.map((item) => {
        const expanded = Boolean(open[item.id]);
        const failed = (item.steps || []).filter((step) => step.status === "failed");
        return <article key={item.id} style={{ borderBottom: "1px solid #ddd", padding: "12px 0" }}>
          <button type="button" onClick={() => setOpen((current) => ({ ...current, [item.id]: !current[item.id] }))} aria-expanded={expanded} style={{ width: "100%", display: "grid", gridTemplateColumns: "minmax(0, 1fr) 130px 120px", gap: 12, textAlign: "left", alignItems: "center", border: 0, background: "transparent", padding: 0, cursor: "pointer" }}>
            <span><strong>{item.title || item.sku}</strong><small style={{ display: "block", color: "#666" }}>{item.sku} · {new Date(item.updated_at || item.created_at).toLocaleString()}</small></span>
            <span style={{ fontWeight: 700, textTransform: "capitalize" }}>{item.state?.replaceAll("_", " ")}</span>
            <span>{expanded ? "Hide steps ↑" : `${item.steps?.filter((step) => step.status === "done").length || 0}/${item.steps?.length || 0} steps · Expand →`}</span>
          </button>
          {item.alert_sent_at && failed.length > 0 && <div role="alert" style={{ marginTop: 10, padding: 10, border: "1px solid #fca5a5", background: "#fef2f2", borderRadius: 6 }}><strong>Item Follower needs your attention.</strong> A step failed after three attempts. Tap Retry to approve another run. <button type="button" disabled={busy === `${item.id}:${failed[0].key}`} onClick={() => void retry(item, failed[0])} style={{ marginLeft: 8, textDecoration: "underline", fontWeight: 700 }}>{busy === `${item.id}:${failed[0].key}` ? "Retrying…" : `Retry ${failed[0].label}`}</button></div>}
          {expanded && <div style={{ marginTop: 12, display: "grid", gap: 8 }}>{(item.steps || []).map((step) => <div key={step.key}>
            <div style={{ display: "grid", gridTemplateColumns: "minmax(130px, 0.5fr) minmax(110px, 0.3fr) minmax(0, 1.2fr) auto", gap: 10, padding: 10, border: "1px solid #e5e7eb", borderRadius: 6 }}><strong>{step.label}</strong><span style={{ color: COLORS[step.status] || "#444", fontWeight: 700 }}>{STATUS[step.status] || step.status}</span><span>{step.detail}{step.attempts ? ` · ${step.attempts} attempts` : ""}{step.url && <a href={step.url} target="_blank" rel="noreferrer" style={{ marginLeft: 8, textDecoration: "underline" }}>Open</a>}</span>{step.status === "failed" && <button type="button" disabled={busy === `${item.id}:${step.key}`} onClick={() => void retry(item, step)}>{busy === `${item.id}:${step.key}` ? "Retrying…" : "Owner-approved retry"}</button>}</div>
            {step.key === "commercial" && step.status === "done" && step.url && <video controls preload="metadata" playsInline style={{ display: "block", width: "min(100%, 320px)", aspectRatio: "9 / 16", margin: "10px auto", background: "#111", borderRadius: 8 }} src={step.url}>Your browser does not support video preview.</video>}
          </div>)}</div>}
        </article>;
      })}
    </div>
  </main>;
}
