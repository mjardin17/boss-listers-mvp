// components/CardTeam.js
// Card value check: Raw, PSA 10, PSA 9, PSA 8 from matching eBay listings, each with its source and a "sold" check link.
import { useEffect, useState } from "react";
import { authedFetch } from "../lib/clientAuth";

const money = (v) => (v !== null && v !== undefined && Number.isFinite(Number(v)) ? `$${Number(v).toLocaleString(undefined, { maximumFractionDigits: 2 })}` : "—");

export default function CardTeam({ initial, autoRun = false }) {
  const [card, setCard] = useState({ player: "", set: "", cardNumber: "", year: "", parallel: "", ...(initial || {}) });
  const [report, setReport] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function run(c) {
    setBusy(true); setError("");
    try {
      const r = await authedFetch("/api/research/card", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(c) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) throw new Error(j.error || "The card check could not run");
      setReport(j);
    } catch (e) { setReport(null); setError(e.message); } finally { setBusy(false); }
  }

  const key = initial ? `${initial.player}|${initial.set}|${initial.cardNumber}` : "";
  useEffect(() => {
    if (!autoRun || !initial || !(initial.player || initial.cardNumber)) return;
    const next = { player: "", set: "", cardNumber: "", year: "", parallel: "", ...initial };
    setCard(next);
    run(next);
  }, [autoRun, key]); // eslint-disable-line react-hooks/exhaustive-deps

  const field = (k, label, w) => (
    <label className="pf-f" style={{ minWidth: w }}>{label}
      <input value={card[k] || ""} onChange={(e) => setCard((c) => ({ ...c, [k]: e.target.value }))} />
    </label>
  );

  return (
    <div className="pf-check">
      <h2 style={{ margin: 0, fontSize: 16 }}>Card value check: Raw, PSA 10, 9, 8</h2>
      <p className="pf-note">Prices from matching eBay listings, counted separately for each grade, with reprints and other printings left out. These are asking prices; tap &quot;sold&quot; on a row to see what really sold. Paper research, not financial advice.</p>
      <div className="pf-row">
        {field("player", "Player / name", 150)}{field("set", "Set", 140)}{field("cardNumber", "Number", 70)}{field("year", "Year", 60)}{field("parallel", "Printing (optional)", 120)}
        <button className="pf-btn primary" disabled={busy || !(card.player || card.cardNumber)} onClick={() => run(card)}>{busy ? "Checking eBay..." : "Check value"}</button>
      </div>
      {error ? <p className="pf-err">{error}</p> : null}
      {report ? (
        <div>
          <table style={{ width: "100%", fontSize: 13, borderCollapse: "collapse", marginTop: 8 }}>
            <thead><tr style={{ textAlign: "left" }}><th>Grade</th><th>Typical</th><th>Low to high</th><th>Listings</th><th>Check</th></tr></thead>
            <tbody>{report.tiers.map((t) => (
              <tr key={t.label} style={{ borderTop: "1px solid rgba(128,128,128,.3)" }}>
                <td><b>{t.label}</b></td>
                <td>{t.found ? money(t.median) : "not enough data"}</td>
                <td>{t.found ? `${money(t.low)} to ${money(t.high)}` : "—"}</td>
                <td>{t.listings || 0}</td>
                <td><a className="pf-link" href={t.source} target="_blank" rel="noopener noreferrer">listings</a> · <a className="pf-link" href={t.soldCheck} target="_blank" rel="noopener noreferrer">sold</a>{t.priceCharting ? <> · <a className="pf-link" href={t.priceCharting} target="_blank" rel="noopener noreferrer">PriceCharting</a></> : null}</td>
              </tr>
            ))}</tbody>
          </table>
          <details><summary className="pf-note" style={{ cursor: "pointer" }}>See the listings each price came from</summary>
            {report.tiers.filter((t) => t.samples && t.samples.length).map((t) => (
              <div key={t.label} style={{ fontSize: 12 }}><b>{t.label}</b><ul style={{ margin: "2px 0 6px", paddingLeft: 18 }}>{t.samples.map((s) => (
                <li key={s.title + s.price}>{money(s.price)} · {s.url ? <a className="pf-link" href={s.url} target="_blank" rel="noopener noreferrer">{s.title}</a> : s.title}</li>
              ))}</ul></div>
            ))}
          </details>
          {report.notes.map((n) => <p key={n} className="pf-note">{n}</p>)}
          <p className="pf-note"><b>{report.label}</b></p>
        </div>
      ) : null}
    </div>
  );
}
