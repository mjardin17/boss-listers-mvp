import { useState } from "react";
import { TENANT_OAUTH_CHANNELS } from "../lib/clientOAuthConnect";
import { authedFetch } from "../lib/clientAuth";

export default function BuddyReconnect({ cards }) {
  const [busy, setBusy] = useState("");
  const [failed, setFailed] = useState("");
  async function reconnect({ id, oauth }) {
    setFailed("");
    setBusy(id);
    try {
      if (oauth.kind === "marketplace") {
        await TENANT_OAUTH_CHANNELS[oauth.platform].connectFn();
      } else {
        const response = await authedFetch(
          `/api/oauth/authorize?platform=${encodeURIComponent(oauth.platform)}`,
        );
        const result = await response.json();
        if (!response.ok || !result.ok || new URL(result.authUrl).protocol !== "https:") throw Error();
        window.location.assign(result.authUrl);
      }
    } catch {
      setFailed(id);
    } finally {
      setBusy("");
    }
  }
  const settings = cards.filter((c) => !c.oauth);
  return (
    <section
      id="reconnect"
      aria-label="What needs me"
      style={{ marginTop: 20, padding: 14, border: "1px solid #d6a441", borderRadius: 10 }}
    >
      <h2 style={{ marginTop: 0 }}>What needs me</h2>
      {!cards.length && <p>No account alerts to show.</p>}
      {cards
        .filter((c) => c.oauth)
        .map((card) => (
          <article key={card.id} style={{ padding: "12px 0", borderTop: "1px solid #354052" }}>
            <strong>{card.label}</strong> · {card.status.replaceAll("_", " ")}
            <p>{card.text.replace(`${card.label}: `, "")}</p>
            {card.oauth && (
              <button type="button" disabled={!!busy} onClick={() => reconnect(card)}>
                {busy === card.id
                  ? "Opening…"
                  : `Reconnect ${card.label}${card.id === "ebay" ? " · sell.fulfillment" : ""}`}
              </button>
            )}
            {failed === card.id && (
              <p role="alert">Could not start authorization. Check the app settings and retry.</p>
            )}
            {(!card.oauth || failed === card.id) && (
              <a href="/connected-accounts" style={{ color: "#f3c969" }}>
                Open connection settings →
              </a>
            )}
          </article>
        ))}
      {!!settings.length && (
        <details>
          <summary>Settings to check ({settings.length})</summary>
          {settings.map((c) => (
            <p key={c.id}>{c.text}</p>
          ))}
          <a href="/connected-accounts" style={{ color: "#f3c969" }}>
            Open connection settings →
          </a>
        </details>
      )}
    </section>
  );
}
