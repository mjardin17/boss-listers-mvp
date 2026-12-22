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
  const [pinterestConnected, setPinterestConnected] = useState(false);
  const [pinterestBoards, setPinterestBoards] = useState([]);
  const [pinterestDefaultBoardId, setPinterestDefaultBoardId] = useState("");
  const [pinterestError, setPinterestError] = useState("");
  const [selectedPinterestBoard, setSelectedPinterestBoard] = useState({});
  const [newPinterestBoardName, setNewPinterestBoardName] = useState("");
  const [pinterestBusy, setPinterestBusy] = useState("");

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

  const loadPinterest = useCallback(async () => {
    setPinterestError("");
    try {
      const statusResponse = await authedFetch("/api/channels/pinterest/status");
      const status = await statusResponse.json();
      if (!status.ok || !status.connected) { setPinterestConnected(false); setPinterestBoards([]); setPinterestDefaultBoardId(""); return; }
      setPinterestConnected(true);
      const boardsResponse = await authedFetch("/api/channels/pinterest/boards");
      const boards = await boardsResponse.json();
      if (!boardsResponse.ok || !boards.ok) throw new Error(boards.error || "Could not load Pinterest boards.");
      setPinterestBoards(boards.boards || []);
      setPinterestDefaultBoardId(boards.selectedBoardId || "");
    } catch (err) { setPinterestError(err instanceof Error ? err.message : "Could not load Pinterest boards."); }
  }, []);

  async function publishPinterest(item, step) {
    const boardId = selectedPinterestBoard[item.id] || step.boardId || pinterestDefaultBoardId;
    if (!boardId) { setPinterestError("Choose a Pinterest board first."); return; }
    if (!window.confirm(`Approve and publish a Pinterest Pin for “${item.title || item.sku}” to the selected board? The Pin uses this item's saved photo and store link.`)) return;
    setPinterestBusy(item.id); setError(""); setNotice(""); setPinterestError("");
    try {
      const response = await authedFetch("/api/item-timeline/pinterest", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ followerId: item.id, boardId, confirm: "PUBLISH_LIVE" }) });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || "Pinterest Pin could not be created.");
      setNotice(`Pinterest Pin verified for ${item.sku}. Open it from the Pinterest step below.`);
      await load();
    } catch (err) { setPinterestError(err instanceof Error ? err.message : "Pinterest Pin could not be created."); await load(); }
    finally { setPinterestBusy(""); }
  }

  async function createPinterestBoard() {
    const name = newPinterestBoardName.trim();
    if (!name) return;
    setPinterestBusy("create-board"); setPinterestError("");
    try {
      const response = await authedFetch("/api/channels/pinterest/boards", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || "Could not create the Pinterest board.");
      setPinterestBoards((rows) => [...rows, data.board]);
      setNewPinterestBoardName("");
    } catch (err) { setPinterestError(err instanceof Error ? err.message : "Could not create the Pinterest board."); }
    finally { setPinterestBusy(""); }
  }

  useEffect(() => { if (requireSession()) { setReady(true); void load(new URLSearchParams(window.location.search).get("sku") || ""); void loadPinterest(); } }, []);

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
    {error && <p role="alert" style={{ color: "#b91c1c" }}>{error}</p>}{notice && <p role="status">{notice}</p>}{pinterestError && <p role="alert" style={{ color: "#b91c1c" }}>{pinterestError}</p>}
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
            {step.key === "social:pinterest" && <section aria-label="Pinterest Pin approval" style={{ margin: "10px 0 16px", padding: 12, border: "1px solid #e2e8f0", borderRadius: 8, background: "#fff" }}>
              <h3 style={{ marginTop: 0 }}>Pinterest Pin · real item photo</h3>
              {item.product?.image_url && <img src={item.product.image_url} alt={`Saved product photo for ${item.title || item.sku}`} style={{ width: 120, height: 120, objectFit: "contain", borderRadius: 6, background: "#f8fafc" }} />}
              {!pinterestConnected ? <p>Connect Pinterest in <Link href="/connected-accounts">Connected Accounts</Link> to load your boards.</p> : <>
                <label style={{ display: "block", margin: "8px 0" }}>Board
                  <select aria-label={`Pinterest board for ${item.sku}`} value={selectedPinterestBoard[item.id] || step.boardId || pinterestDefaultBoardId} onChange={(event) => setSelectedPinterestBoard((current) => ({ ...current, [item.id]: event.target.value }))} style={{ display: "block", padding: 8, minWidth: 260 }}>
                    <option value="">Choose a board…</option>{pinterestBoards.map((board) => <option key={board.id} value={board.id}>{board.name}</option>)}
                  </select>
                </label>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", margin: "8px 0" }}>
                  <input aria-label="New Pinterest board name" value={newPinterestBoardName} onChange={(event) => setNewPinterestBoardName(event.target.value)} placeholder="New board name" maxLength={50} />
                  <button type="button" disabled={pinterestBusy === "create-board" || !newPinterestBoardName.trim()} onClick={() => void createPinterestBoard()}>{pinterestBusy === "create-board" ? "Creating…" : "Create board"}</button>
                </div>
                {step.status !== "done" && <button type="button" disabled={!item.product?.image_url || !pinterestConnected || !pinterestBoards.length || !((selectedPinterestBoard[item.id] || step.boardId || pinterestDefaultBoardId)) || Boolean(pinterestBusy)} onClick={() => void publishPinterest(item, step)}>{pinterestBusy === item.id ? "Publishing & verifying…" : step.status === "failed" ? "Approve retry & publish Pin" : "Approve & publish Pin"}</button>}
                {step.status === "done" && step.url && <p>Pin verified. <a href={step.url} target="_blank" rel="noreferrer" style={{ textDecoration: "underline", fontWeight: 700 }}>Open Pin on Pinterest ↗</a></p>}
              </>}
            </section>}
          </div>)}</div>}
        </article>;
      })}
    </div>
  </main>;
}
