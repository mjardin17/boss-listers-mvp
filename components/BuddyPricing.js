import { useEffect, useState } from "react";
import { authedFetch } from "../lib/clientAuth";
const usd = (n) => (n == null ? "Unavailable" : `$${Number(n).toFixed(2)}`);
export function WeeklyProfit({ report: r }) {
  if (!r) return null;
  const item = (x) => (x ? `${x.name} (${usd(x.profit)})` : "No priced sales");
  return (
    <article style={{ background: "#172334", padding: 14, borderRadius: 8 }}>
      <h3>Weekly profit · week of {r.start}</h3>
      <p>
        {usd(r.profit)} before ads · <b>{usd(r.afterAds)} after ads</b>
      </p>
      <p>
        {r.lines} lines included, {r.estimated} using current costs or estimates. {r.excluded} orders or lines
        excluded for missing data or currency.
      </p>
      {[
        ["Channel", r.byChannel],
        ["Category", r.byCategory],
      ].map(([label, groups]) => (
        <div key={label}>
          <b>{label} · before ads</b>
          <ul>
            {groups.map((g) => (
              <li key={g.name}>
                {g.name} · {g.units} units · {usd(g.profit)}
              </li>
            ))}
          </ul>
        </div>
      ))}
      <p>
        Best: {item(r.best)} · Worst: {item(r.worst)}
      </p>
      <p>
        Tracked ads: {r.ads.sales} sales · {usd(r.ads.spend)} spend · {usd(r.ads.profit)} estimated net return
        · {r.ads.roiPct == null ? "ROI unavailable" : `${r.ads.roiPct}% ROI`}
      </p>
    </article>
  );
}
export default function BuddyPricing() {
  const [data, setData] = useState(null),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [input, setInput] = useState("");
  async function load(body) {
    setBusy(true);
    setMessage("");
    try {
      const request = async (payload) => {
        const confirm = payload?.id != null;
        const r = await authedFetch(
          confirm ? "/api/buddy/confirm" : "/api/buddy/repricing",
          payload
            ? {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(
                  confirm ? { action: { type: "pricing_decision", ...payload } } : payload,
                ),
              }
            : {},
        );
        const j = await r.json();
        if (!j.ok) throw Error(j.error || "Pricing unavailable.");
        return j;
      };
      if (body) {
        await request(body);
        if (body.decision === "configure")
          setMessage(
            "Saved for the next Morning Run. Previous proposals with a different floor cannot be approved.",
          );
      }
      const { repricing } = await request();
      setData(repricing);
      setInput(repricing.marginPct ?? "");
    } catch (e) {
      setMessage(e.message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    load();
  }, []);
  return (
    <section
      id="repricing"
      style={{ marginTop: 20, padding: 14, border: "1px solid #55b894", borderRadius: 10 }}
    >
      <h2>Pricing & relists</h2>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          load({ decision: "configure", marginPct: Number(input) });
        }}
      >
        <label>
          Minimum profit as % of selling price{" "}
          <input
            type="number"
            required
            min="0"
            max="99.99"
            step="0.01"
            value={input}
            onChange={(e) => setInput(e.target.value)}
          />
        </label>{" "}
        <button disabled={busy}>Save floor</button>{" "}
        <button disabled={busy} type="button" onClick={() => load()}>
          Refresh
        </button>
      </form>
      <p role="status">{message}</p>
      {data && (
        <>
          <p>
            {data.date} · {data.items.filter((q) => q.state === "pending").length} awaiting your yes. Drafts
            require manual posting; only Outpost prices can change here.
          </p>
          {data.items.map((q) => (
            <article key={q.id} style={{ padding: 12, borderTop: "1px solid #354052" }}>
              <b>
                {q.kind === "relist" ? "Relist" : "Price"} · {q.title} · {q.sku}{" "}
                {q.listingId && `#${q.listingId}`}
              </b>
              <p>{q.reason}</p>
              {q.newTitle && (
                <p>
                  Proposed title: <b>{q.newTitle}</b>
                </p>
              )}
              {q.state === "pending" ? (
                <>
                  <button
                    disabled={busy || data.marginPct !== q.marginPct}
                    onClick={() => load({ id: q.id, decision: "approve" })}
                  >
                    {q.manual ? "Yes, save draft" : `Yes, set Outpost to ${usd(q.to)}`}
                  </button>{" "}
                  <button disabled={busy} onClick={() => load({ id: q.id, decision: "decline" })}>
                    Decline
                  </button>
                </>
              ) : (
                <strong>{q.state === "draft" ? "Approved draft · not posted" : q.state}</strong>
              )}
            </article>
          ))}
        </>
      )}
    </section>
  );
}
