// components/MarketTeam.js
// Research page section: ask one plain question about a coin; three analysts report live numbers, each with its source.
// Paper research only: no buy/sell/hold call, no trades, no wallet.
import { useEffect, useState } from "react";
import { authedFetch } from "../lib/clientAuth";

const fmt = (x) => {
  if (x.value === null || x.value === undefined) return "not available";
  const v = Number(x.value);
  if (x.unit === "%") return `${v > 0 ? "+" : ""}${v}%`;
  if (x.unit === "USD") return v >= 1e6 ? `$${(v / 1e9 >= 1 ? (v / 1e9).toFixed(2) + "B" : (v / 1e6).toFixed(1) + "M")}` : `$${v < 1 ? v.toPrecision(4) : v.toFixed(2)}`;
  if (x.unit === "x") return `${v}x`;
  if (x.unit === "rank") return `#${v}`;
  return String(v);
};

function Analyst({ title, rows }) {
  return (
    <div style={{ flex: "1 1 220px" }}>
      <h3 style={{ margin: "8px 0 4px", fontSize: 14 }}>{title}</h3>
      {rows.map((x) => (
        <div key={x.label} style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 13, padding: "2px 0" }}>
          <span>{x.label}</span>
          <a className="pf-link" href={x.source} target="_blank" rel="noopener noreferrer" title="Source of this number">{fmt(x)}</a>
        </div>
      ))}
    </div>
  );
}

function List({ title, items }) {
  if (!items.length) return null;
  return (<div><b style={{ fontSize: 13 }}>{title}</b><ul style={{ margin: "4px 0 8px", paddingLeft: 18, fontSize: 13 }}>{items.map((t) => <li key={t}>{t}</li>)}</ul></div>);
}

export default function MarketTeam() {
  const [question, setQuestion] = useState("");
  const [report, setReport] = useState(null);
  const [log, setLog] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const loadLog = () => authedFetch("/api/research/market").then((r) => r.json()).then((j) => j.ok && setLog(j.reports || [])).catch(() => {});
  useEffect(() => { loadLog(); }, []);

  async function ask() {
    setBusy(true); setError("");
    try {
      const r = await authedFetch("/api/research/market", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ question }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) throw new Error(j.error || "The research team could not run");
      setReport(j); loadLog();
    } catch (e) { setReport(null); setError(e.message); } finally { setBusy(false); }
  }

  return (
    <div className="pf-check">
      <h2 style={{ margin: 0, fontSize: 16 }}>Market research team (paper only)</h2>
      <p className="pf-note">Ask one plain question about a coin. Three analysts (quant, risk, market) pull live prices from a free public source; tap any number to see where it came from. It shows the points on each side, never a buy or sell call. Nothing is traded, no wallet is connected, and this is not financial advice.</p>
      <div className="pf-row">
        <label className="pf-f" style={{ flex: 1, minWidth: 200 }}>Question
          <input style={{ width: "100%" }} value={question} maxLength={300} onChange={(e) => setQuestion(e.target.value)} placeholder="e.g. what is going on with solana right now?" />
        </label>
        <button className="pf-btn primary" disabled={busy || !question.trim()} onClick={ask}>{busy ? "Researching..." : "Ask the team"}</button>
      </div>
      {error ? <p className="pf-err">{error}</p> : null}
      {report ? (
        <div>
          <p className="pf-note"><b>{report.label}</b> {report.coin.name} ({report.coin.symbol}) · <a className="pf-link" href={report.coin.page} target="_blank" rel="noopener noreferrer">coin page</a> · read {new Date(report.at).toLocaleString()}</p>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 16 }}>
            <Analyst title="Quant: price and trend" rows={report.analysts.quant} />
            <Analyst title="Risk: swings and size" rows={report.analysts.risk} />
            <Analyst title="Market: the bigger picture" rows={report.analysts.macro} />
          </div>
          <List title="Points up" items={report.sides.pointsUp} />
          <List title="Points down" items={report.sides.pointsDown} />
          <List title="Not in this data" items={report.sides.unknown} />
          <p className="pf-note">{report.note}</p>
        </div>
      ) : null}
      {log.length ? (
        <details><summary className="pf-note" style={{ cursor: "pointer" }}>Saved reports ({log.length})</summary>
          <ul style={{ fontSize: 13, paddingLeft: 18 }}>{log.map((r) => <li key={r.at + r.coin.id}>{new Date(r.at).toLocaleString()}: {r.coin.name}, ${Number(r.analysts.quant[0].value).toPrecision(5)}, “{r.question}”</li>)}</ul>
          <p className="pf-note">Every report is saved with its numbers and source links in research-output/market-log.jsonl on your PC.</p>
        </details>
      ) : null}
    </div>
  );
}
