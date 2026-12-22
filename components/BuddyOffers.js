import { useEffect, useState } from "react";
import { authedFetch } from "../lib/clientAuth";

// Best Offer auto-responder rules. A rule per store item: Buddy accepts at or
// above the accept price, counters between the 25% margin floor and it, and
// declines below the floor. Every rule starts OFF and each action is logged
// with a plain-words reason.
export default function BuddyOffers() {
  const [rules, setRules] = useState([]);
  const [actions, setActions] = useState([]);
  const [sku, setSku] = useState("");
  const [price, setPrice] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  async function load() {
    try {
      const r = await authedFetch("/api/buddy/offers");
      const j = await r.json();
      if (!r.ok || !j.ok) throw Error(j.error || "Offer rules could not be loaded.");
      setRules(j.offers?.rules || []);
      setActions(j.offers?.actions || []);
    } catch (e) {
      setNotice(e.message || "Offer rules could not be loaded.");
    }
  }
  useEffect(() => {
    load();
  }, []);
  async function configure(payload) {
    setBusy(true);
    setNotice("");
    try {
      const r = await authedFetch("/api/buddy/offers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision: "configure", ...payload }),
      });
      const j = await r.json();
      if (!r.ok || !j.ok) throw Error(j.error || "The rule could not be saved.");
      setNotice(j.message || "Saved.");
      await load();
    } catch (e) {
      setNotice(e.message || "The rule could not be saved.");
    } finally {
      setBusy(false);
    }
  }
  const usd = (n) => (n == null ? "—" : `$${Number(n).toFixed(2)}`);
  return (
    <section
      id="offers"
      aria-label="Best Offer auto-responder"
      style={{
        marginTop: 24,
        padding: 16,
        border: "1px solid #34445d",
        borderRadius: 12,
        background: "#111b2a",
      }}
    >
      <h2 style={{ marginTop: 0 }}>Best Offer auto-responder</h2>
      <p>
        One rule per item, off until you turn it on. On: offers at or above your accept price are accepted,
        offers between the 25% margin floor and it get a counter, offers below the floor are declined. Every
        action is logged below with the reason. The responder runs with the Morning Run.
      </p>
      {notice && (
        <p role="status" style={{ whiteSpace: "pre-wrap" }}>
          {notice}
        </p>
      )}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <label>
          SKU{" "}
          <input
            aria-label="SKU for the offer rule"
            value={sku}
            onChange={(e) => setSku(e.target.value)}
            style={{ width: 140, padding: 6 }}
            placeholder="store SKU"
          />
        </label>
        <label>
          Accept at ${" "}
          <input
            aria-label="Accept price"
            type="number"
            min="0.01"
            step="0.01"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            style={{ width: 100, padding: 6 }}
          />
        </label>
        <button
          disabled={busy || !sku.trim() || !price}
          onClick={() => {
            configure({ sku: sku.trim(), acceptPrice: Number(price), enabled: false });
            setSku("");
            setPrice("");
          }}
        >
          Save rule (off)
        </button>
      </div>
      {!rules.length ? (
        <p>No rules yet. Add the SKU and the price where a yes is automatic.</p>
      ) : (
        rules.map((rule) => (
          <article
            key={rule.sku}
            style={{
              borderTop: "1px solid #28364a",
              padding: "10px 0",
              display: "flex",
              gap: 10,
              flexWrap: "wrap",
              alignItems: "center",
            }}
          >
            <b>{rule.sku}</b>
            <span>
              accept at {usd(rule.acceptPrice)} ·{" "}
              <b style={{ color: rule.enabled ? "#55b894" : "#9fb0c7" }}>{rule.enabled ? "ON" : "off"}</b>
            </span>
            <button
              disabled={busy}
              onClick={() =>
                configure({ sku: rule.sku, acceptPrice: rule.acceptPrice, enabled: !rule.enabled })
              }
            >
              {rule.enabled ? "Turn off" : "Turn on"}
            </button>
          </article>
        ))
      )}
      <h3 style={{ marginBottom: 4 }}>Action log</h3>
      {!actions.length && <p>Nothing yet. Actions appear here the moment a rule answers an offer.</p>}
      {actions.map((action, i) => (
        <p
          key={`${action.offerId}-${i}`}
          style={{ borderTop: "1px solid #22304a", padding: "6px 0", whiteSpace: "pre-wrap" }}
        >
          <b>{action.outcome === "done" ? action.action : `${action.action} (failed)`}</b> ·{" "}
          {action.sku || action.listingId || "item"} · offer {usd(action.buyerPrice)}
          {action.counterPrice != null ? ` → counter ${usd(action.counterPrice)}` : ""} — {action.reason}
        </p>
      ))}
    </section>
  );
}
