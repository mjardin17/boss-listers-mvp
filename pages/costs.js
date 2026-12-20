"use client";

// The "fill in item costs" screen: every product with no cost recorded, sorted
// by price, with a box to type what was paid per item, a bulk "set one cost for
// many selected items" action, a per-item suggestion from sourcing records
// (what was already paid), and a SKU,cost CSV import. Saved to products.cost.
// Nothing is listed, posted or bought.
import { useEffect, useRef, useState } from "react";
import Head from "next/head";
import { authedFetch, requireSession } from "../lib/clientAuth";

const money = (n) =>
  n != null && Number.isFinite(Number(n)) ? `$${Number(n).toFixed(2)}` : "—";
const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
};

const CSS = `
.costs-root{min-height:100vh;background:#0c121c;color:#f1e9d6;font:15px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;font-variant-numeric:tabular-nums}
.costs-root *{box-sizing:border-box}
.costs-top{display:flex;align-items:baseline;justify-content:space-between;gap:16px;padding:20px 28px;border-bottom:1px solid #1f2a3b;flex-wrap:wrap}
.costs-top h1{margin:0;font-size:20px;font-weight:650;letter-spacing:-.01em}
.costs-top p{margin:0;color:#8e9db3;font-size:13px}
.costs-link{color:#e0a84a;font-size:13px}
.costs-body{padding:22px 28px;display:grid;gap:16px;max-width:1080px}
.costs-panel{display:grid;gap:12px;padding:14px;border:1px solid #1f2a3b;border-radius:12px;background:#111927}
.costs-panel h2{margin:0;font-size:17px;font-weight:650}
.costs-note{margin:0;color:#8e9db3;font-size:13px}
.costs-warn{margin:0;color:#e0a84a;font-size:13px}
.costs-err{margin:0;color:#e8917f;font-size:13px}
.costs-kpi{display:flex;flex-wrap:wrap;gap:10px}
.costs-kpi div{padding:10px 12px;border:1px solid #1f2a3b;border-radius:10px;background:#0c121c;min-width:110px}
.costs-kpi b{display:block;font-size:20px;font-weight:650}
.costs-kpi span{font-size:12px;color:#8e9db3}
.costs-table{width:100%;border-collapse:separate;border-spacing:0}
.costs-table th{text-align:left;padding:10px 12px;font-size:12px;font-weight:650;color:#8e9db3;border-bottom:1px solid #1f2a3b;background:#0c121c}
.costs-table td{padding:10px 12px;border-bottom:1px solid #161f2e;vertical-align:middle}
.costs-table tr:last-child td{border-bottom:0}
.costs-table tr.selected td{background:#1b2a3d}
.costs-sku{font-weight:600;width:150px}
.costs-title{width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.costs-price{text-align:right;width:90px}
.costs-cost{width:150px}
.costs-suggest{width:210px;color:#a7c7a7;font-size:12.5px}
.costs-acts{width:170px;text-align:right}
.costs-empty{color:#8e9db3;padding:30px 4px;margin:0;text-align:center}
.costs-f{display:grid;gap:5px;font-size:12px;color:#8e9db3;font-weight:600}
.costs-f input,.costs-f select{width:100%;padding:8px 10px;border-radius:8px;border:1px solid #33425a;background:#0c121c;color:#f1e9d6;font:inherit;font-weight:400}
.costs-f input:focus-visible{outline:2px solid #e0a84a;outline-offset:1px}
.costs-btn{all:unset;cursor:pointer;padding:8px 13px;border-radius:8px;font-size:13px;font-weight:600;white-space:nowrap;text-align:center}
.costs-btn.primary{background:#e0a84a;color:#1b1407}
.costs-btn.primary:hover{background:#eab865}
.costs-btn.quiet{border:1px solid #33425a;color:#c9d2e0}
.costs-btn.quiet:hover{border-color:#8e9db3;color:#f1e9d6}
.costs-btn:disabled{opacity:.45;cursor:not-allowed}
.costs-btn.tiny{padding:5px 9px;font-size:12px}
.costs-chip{display:inline-flex;align-items:center;gap:6px;padding:4px 8px;border-radius:6px;border:1px solid #2d4a3a;background:#142a1c;color:#a7c7a7;font-size:12px}
.costs-chip .use{color:#e0a84a;text-decoration:none;border-bottom:1px solid transparent}
.costs-chip .use:hover{border-bottom-color:#e0a84a}
.costs-file{border:1px solid #33425a;background:#0c121c;color:#c9d2e0;padding:8px 10px;border-radius:8px;cursor:pointer;font-size:13px}
.costs-file input{display:none}
.costs-ok{color:#8fd19e}
.result{margin-top:10px;padding:12px;border:1px solid #1f2a3b;border-radius:10px;background:#0c121c}
.result b{color:#f1e9d6}
@media (max-width:760px){.costs-table{font-size:12px}.costs-table th,.costs-table td{padding:8px 10px}.costs-acts{flex-direction:column;gap:6px;align-items:flex-start;text-align:left}.costs-body,.costs-top{padding-left:16px;padding-right:16px}}
`;

function useCsvFile(onText) {
  const inputRef = useRef(null);
  const pick = (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!file) return;
    if (!/^\s*text\/csv|,\s*csves?\s*$/.test(file.type) && !file.name.toLowerCase().endsWith(".csv")) {
      // still try — some browsers send text/plain
    }
    const reader = new FileReader();
    reader.onload = () => onText(String(reader.result || ""));
    reader.onerror = () => onText("");
    reader.readAsText(file);
  };
  return (
    <>
      <label className="costs-file">Choose a SKU,cost CSV<input type="file" accept=".csv" ref={inputRef} onChange={pick} /></label>
      <p className="costs-note">First row must be the header: sku,cost. Matching SKUs are updated; anything that does not match a product is listed as unmatched.</p>
    </>
  );
}

// True profit: per week and per sale, from eBay Finances fees and label costs.
// Also the sold items that may match more than one eBay order, waiting for a yes or no.
const usd = (n) => (n == null || !Number.isFinite(Number(n)) ? "—" : `${Number(n) < 0 ? "-" : ""}$${Math.abs(Number(n)).toFixed(2)}`);
function TrueProfit() {
  const [data, setData] = useState(null);
  const [err, setErr] = useState("");
  const [busyId, setBusyId] = useState("");

  async function load() {
    try {
      const r = await authedFetch("/api/costs/profit");
      const j = await r.json();
      if (!r.ok || j.ok === false) throw new Error(j.error || "True profit could not be read.");
      setData(j);
      setErr("");
    } catch (e) { setErr(e.message || "True profit could not be read."); }
  }
  useEffect(() => { load(); }, []);

  async function decide(id, action) {
    setBusyId(id); setErr("");
    try {
      const r = await authedFetch("/api/costs/profit", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, action }) });
      const j = await r.json();
      if (!r.ok || j.ok === false) throw new Error(j.error || "That decision could not be saved.");
      await load();
    } catch (e) { setErr(e.message || "That decision could not be saved."); }
    finally { setBusyId(""); }
  }

  if (!data) return <section className="costs-panel" aria-label="True profit"><h2>True profit</h2><p className="costs-note">{err || "Loading true profit…"}</p></section>;
  const weeks = data.weeks || [];
  const sales = data.sales || [];
  const unsure = data.unsure || [];
  return (
    <>
      <section className="costs-panel" aria-label="True profit">
        <h2>True profit by week</h2>
        <p className="costs-note">
          Sale price, plus what the buyer paid for shipping, minus item cost, eBay fees, shipping labels (eBay and Shippo) and refunds. Fees and eBay label costs come from eBay Finances.
          {data.financeStatus !== "ok" && <> <b>eBay fees are not current yet.</b> {data.financeDetail || ""}</>}
        </p>
        {weeks.length === 0 ? <p className="costs-empty">No sales in the last 120 days yet.</p> : (
          <table className="costs-table" style={{ width: "100%" }}>
            <thead><tr><th>Week of</th><th>Sales</th><th>Sales $</th><th>eBay fees</th><th>Labels</th><th>Item cost</th><th>True profit</th><th>Still missing</th></tr></thead>
            <tbody>
              {weeks.map((w) => (
                <tr key={w.start}>
                  <td>{w.start}</td><td>{w.orders}</td><td>{usd(w.revenue + w.buyerShipping)}</td><td>{usd(-w.fees)}</td><td>{usd(-w.labelCost)}</td><td>{usd(-w.itemCost)}</td>
                  <td><b>{usd(w.net)}</b></td><td>{w.incomplete || "0"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="costs-panel" aria-label="Profit per sale">
        <h2>True profit per sale</h2>
        {sales.length === 0 ? <p className="costs-empty">No sales yet.</p> : (
          <table className="costs-table" style={{ width: "100%" }}>
            <thead><tr><th>Sold</th><th>Item</th><th>Sale + shipping paid</th><th>eBay fees</th><th>Labels</th><th>Item cost</th><th>True profit</th></tr></thead>
            <tbody>
              {sales.map((s) => (
                <tr key={s.key}>
                  <td>{s.soldAt ? String(s.soldAt).slice(0, 10) : "—"}</td>
                  <td title={s.orderId}>{s.title || s.orderId}</td>
                  <td>{usd(s.revenue + s.buyerShipping - (s.refundAmount || 0))}</td>
                  <td>{usd(-(s.ebayFinalValueFee + s.ebayOtherFees))}</td>
                  <td>{usd(-s.labelCost)}</td>
                  <td>{usd(-s.itemCost)}</td>
                  <td><b>{usd(s.net)}</b>{!s.complete && <span className="costs-note" title={(s.missing || []).join(", ")}> · incomplete</span>}{s.refunded ? " · refunded" : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="costs-panel" aria-label="Sale matches" id="sale-matches">
        <h2>Confirm sale matches</h2>
        <p className="costs-note">These sold items fit more than one eBay order, or fit one loosely. Confirm the right order, or reject it so it is not counted.</p>
        {unsure.length === 0 ? <p className="costs-empty">Nothing waiting for you.</p> : (
          <table className="costs-table" style={{ width: "100%" }}>
            <thead><tr><th>SKU</th><th>eBay order</th><th>Why unsure</th><th>Decide</th></tr></thead>
            <tbody>
              {unsure.map((u) => (
                <tr key={u.id}>
                  <td>{u.sku}</td><td>{u.orderId}</td><td>{(u.reasons || []).join("; ")}</td>
                  <td>
                    <button className="costs-btn primary tiny" disabled={busyId === u.id} onClick={() => decide(u.id, "confirm")}>Yes, it matches</button>{" "}
                    <button className="costs-btn quiet tiny" disabled={busyId === u.id} onClick={() => decide(u.id, "reject")}>No</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {err && <p className="costs-err" role="alert">{err}</p>}
      </section>
    </>
  );
}

export default function CostsPage() {
  const [ready, setReady] = useState(false);
  const [items, setItems] = useState([]);
  const [count, setCount] = useState(0);
  const [selected, setSelected] = useState(new Set());
  const [bulkCost, setBulkCost] = useState("");
  const [draftCosts, setDraftCosts] = useState({}); // sku -> typed cost text
  const [saving, setSaving] = useState(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [result, setResult] = useState(null);

  useEffect(() => {
    if (requireSession()) load();
  }, []);

  async function load() {
    setBusy(true); setError(""); setResult(null);
    try {
      const r = await authedFetch("/api/costs");
      const j = await r.json();
      if (!r.ok || j.ok === false) throw new Error(j.error || "Could not load the missing-cost list.");
      const list = (j.items || []).map((it) => ({ ...it, suggestedCost: (it.suggested && it.suggested.cost) || null, suggestedSource: it.suggested && it.suggested.source }));
      setItems(list);
      setCount(j.count || list.length);
      setDraftCosts(Object.fromEntries(list.map((it) => [it.sku, it.cost == null ? "" : String(it.cost)])));
    } catch (e) { setError(e.message || "Could not load the missing-cost list."); }
    finally { setBusy(false); }
  }

  const toggleAll = (checked) => {
    if (checked) setSelected(new Set(items.map((it) => it.sku)));
    else setSelected(new Set());
  };
  const toggleOne = (sku) => setSelected((old) => { const next = new Set(old); if (next.has(sku)) next.delete(sku); else next.add(sku); return next; });

  async function saveOne(item) {
    const cost = num(draftCosts[item.sku]);
    if (cost == null) return setError("Enter a cost of 0 or more.");
    setSaving((old) => new Set([...old, item.sku]));
    setError("");
    try {
      const r = await authedFetch("/api/costs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "set", sku: item.sku, cost }) });
      const j = await r.json();
      if (!r.ok || j.ok === false) throw new Error(j.error || "Could not save that cost.");
      setItems((old) => old.map((it) => it.sku === item.sku ? { ...it, cost: j.item.cost, suggestedCost: null, suggestedSource: null } : it));
      setSelected((old) => { const next = new Set(old); next.delete(item.sku); return next; });
      setDraftCosts((old) => { const next = { ...old }; delete next[item.sku]; return next; });
      setNote(`Saved ${money(cost)} as what ${item.sku} cost.`);
    } catch (e) { setError(e.message || "Could not save that cost."); }
    finally { setSaving((old) => new Set([...old].filter((s) => s !== item.sku))); }
  }

  function useSuggestion(item) {
    setSelected((old) => { const next = new Set(old); next.add(item.sku); return next; });
    setBulkCost(money(item.suggestedCost));
    setNote(`Suggested ${money(item.suggestedCost)} for ${item.sku} ({item.suggestedSource}). Select more items, then apply to all selected.`);
  }

  async function applyBulk(e) {
    e.preventDefault();
    if (!selected.size) return setError("Select at least one item.");
    const cost = num(bulkCost);
    if (cost == null) return setError("Enter a cost of 0 or more.");
    setBusy(true); setError("");
    try {
      const r = await authedFetch("/api/costs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "bulk", skus: [...selected], cost }) });
      const j = await r.json();
      if (!r.ok || j.ok === false) throw new Error(j.error || "Could not apply to all selected.");
      setItems((old) => old.map((it) => selected.has(it.sku) ? { ...it, cost, suggestedCost: null, suggestedSource: null } : it));
      setSelected(new Set());
      setBulkCost("");
      setNote(`Set what was paid to ${money(cost)} on ${j.updated} item${j.updated === 1 ? "" : "s"}.`);
      if (j.errors && j.errors.length) setError(j.errors.map((x) => `${x.sku}: ${x.error}`).join("; "));
    } catch (e) { setError(e.message || "Could not apply to all selected."); }
    finally { setBusy(false); }
  }

  async function importCsv(csvText) {
    setBusy(true); setError(""); setResult(null);
    try {
      const r = await authedFetch("/api/costs/import", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ csv: csvText }) });
      const j = await r.json();
      if (!r.ok || j.ok === false) throw new Error(j.error || "The import did not complete.");
      setResult(j);
      if (j.updated) setNote(`Imported costs for ${j.updated} product${j.updated === 1 ? "" : "s"}.`);
      if (j.unmatched && j.unmatched.length) setError(`${j.unmatched.length} row${j.unmatched.length === 1 ? "" : "s"} did not match a product SKU.`);
      await load();
    } catch (e) { setError(e.message || "The import did not complete."); }
    finally { setBusy(false); }
  }

  const shown = items.length ? (
    <>
      <form className="costs-panel" onSubmit={(e) => { e.preventDefault(); applyBulk(e); }}>
        <h2>Set one cost for selected items</h2>
        <div className="costs-f">
          <label>Cost to apply{selected.size ? ` to ${selected.size} selected item${selected.size === 1 ? "" : "s"}` : ""}</label>
          <input name="bulk" type="number" min="0" step="0.01" value={bulkCost} onChange={(e) => setBulkCost(e.target.value)} placeholder="$0.00" disabled={busy} />
          {selected.size && <button className="costs-btn primary" disabled={busy || !num(bulkCost)}>Apply to selected</button>}
          <button type="button" className="costs-btn quiet" disabled={busy || !selected.size} onClick={() => toggleAll(false)}>Clear selection</button>
        </div>
      </form>

      <table className="costs-table" aria-label="Products missing a cost">
        <thead>
          <tr>
            <th style={{width:40}}><input type="checkbox" checked={selected.size === items.length && items.length > 0} onChange={(e) => toggleAll(e.target.checked)} /></th>
            <th>SKU</th>
            <th>Item</th>
            <th>Your price</th>
            <th>What you paid</th>
            <th>Suggested cost</th>
            <th>Save</th>
          </tr>
        </thead>
        <tbody>
          {items.map((it) => (
            <tr key={it.sku} className={selected.has(it.sku) ? "selected" : undefined}>
              <td><input type="checkbox" checked={selected.has(it.sku)} onChange={() => toggleOne(it.sku)} /></td>
              <td className="costs-sku" title={it.sku}>{it.sku}</td>
              <td className="costs-title" title={it.title}>{it.title}</td>
              <td className="costs-price">{money(it.price)}</td>
              <td className="costs-cost">
                <form onSubmit={(e) => { e.preventDefault(); saveOne(it); }} style={{display:"flex",gap:6,alignItems:"center"}}>
                  <input name="cost" type="number" min="0" step="0.01" value={draftCosts[it.sku] == null ? "" : draftCosts[it.sku]} onChange={(e) => setDraftCosts((old) => ({ ...old, [it.sku]: e.target.value }))} placeholder="$0.00" disabled={saving.has(it.sku)} />
                  <button className="costs-btn primary tiny" disabled={saving.has(it.sku) || num(draftCosts[it.sku]) == null}>Save</button>
                </form>
              </td>
              <td className="costs-suggest">
                {it.suggestedCost != null ? (
                  <div className="costs-chip">{money(it.suggestedCost)} paid on a sourcing record <a className="use" onClick={(e) => { e.preventDefault(); useSuggestion(it); }}>use this</a></div>
                ) : (
                  <span style={{color:"#555"}}>nothing known yet</span>
                )}
              </td>
              <td className="costs-acts">{saving.has(it.sku) ? "Saving…" : null}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {items.length === 0 && <p className="costs-empty">Every active product has a cost recorded. Profit, repricing and margin floors can now use it.</p>}
    </>
  ) : (
    <p className="costs-empty">Loading your products…</p>
  );

  const shell = (children) => (
    <>
      <Head><title>Fill in item costs · Boss Listers</title></Head>
      <main className="costs-root">
        <style dangerouslySetInnerHTML={{ __html: CSS }} />
        {children}
      </main>
    </>
  );

  if (!ready) return null;

  return shell(
    <>
      <header className="costs-top">
        <div>
          <h1>Fill in item costs</h1>
          <p>{count} active product{count === 1 ? "" : "s"} still have no cost recorded. <a className="costs-link" href="/stock">Stock</a> · <a className="costs-link" href="/buddy-live">Buddy Live</a></p>
        </div>
      </header>

      <div className="costs-body">
        <TrueProfit />

        <section className="costs-panel" aria-label="Import costs">
          <h2>Import costs from a CSV</h2>
          <p className="costs-note">A row per item: sku,cost. Matching SKUs are updated; anything that does not match a product is reported as unmatched.</p>
          <form onSubmit={(e) => { e.preventDefault(); const el = e.target.elements.csv; importCsv(el.value); el.value = ""; }}>
            <textarea name="csv" rows={4} placeholder="sku,cost&#10;CARD-001,4.50&#10;BOOK-002,12.00" style={{width:"100%",font:"13px ui-monospace,SFMono-Regular,Menlo,monospace",padding:"8px",borderRadius:"8px",border:"1px solid #33425a",background:"#0c121c",color:"#f1e9d6"}} required></textarea>
            <div style={{display:"flex",gap:8,alignItems:"center",marginTop:10}}>
              <button className="costs-btn primary" disabled={busy}>Import CSV</button>
              <button type="button" className="costs-btn quiet" disabled={busy} onClick={() => importCsv("sku,cost\nEXAMPLE-SKU,9.99\n")}>Try the example</button>
            </div>
          </form>
        </section>

        <section className="costs-panel" aria-label="Missing costs">
          <h2>Products missing a cost</h2>
          <p className="costs-note">Type what you paid per item, or select several and set one cost for them all at once. Suggestions come from sourcing records you already saved.</p>
          {shown}
        </section>

        {error && <p className="costs-err" role="alert">{error}</p>}
        {note && <p className="costs-ok" role="status">{note}</p>}
        {result && (
          <div className="result">
            <b>Import result</b>
            <p>{result.updated} cost{result.updated === 1 ? "" : "s"} applied · {result.unmatched && result.unmatched.length ? result.unmatched.length + " unmatched" : "all rows matched"}</p>
            {result.unmatched && result.unmatched.length && (
              <ul style={{margin:"6px 0 0",paddingLeft:18,color:"#8e9db3",fontSize:"12.5px"}}>
                {result.unmatched.map((u) => <li key={`${u.line}-${u.sku}`}>{u.sku} — {u.reason}</li>)}
              </ul>
            )}
          </div>
        )}
      </div>
    </>
  );
}
