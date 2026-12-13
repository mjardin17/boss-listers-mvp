import { useCallback, useEffect, useState } from "react";
import { authedFetch } from "../lib/clientAuth";

const KIND_LABEL = { connection: "reconnect", key: "missing key", setting: "setting" };
const KIND_COLOR = { connection: "#b3541e", key: "#8a6d1a", setting: "#1e5e8a" };

/** The single "what still needs Josh" list: keys, reconnects and settings. */
export default function BuddyNeedsJosh() {
  const [items, setItems] = useState(null);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    try {
      const data = await authedFetch("/api/buddy/needs-josh").then((response) => response.json());
      if (data?.ok) { setItems(data.items || []); setError(""); }
      else setError(data?.error || "Could not load the needs-you list.");
    } catch {
      setError("Could not load the needs-you list.");
    }
  }, []);

  useEffect(() => {
    refresh();
    window.addEventListener("buddy-needs-josh-refresh", refresh);
    return () => window.removeEventListener("buddy-needs-josh-refresh", refresh);
  }, [refresh]);

  return (
    <section
      id="needs-josh"
      style={{ padding: 14, border: "1px solid #d6a441", borderRadius: 8, marginBottom: 16 }}
    >
      <h2 style={{ marginTop: 0 }}>What still needs you</h2>
      {error ? <p style={{ color: "#a00" }}>{error}</p> : null}
      {!error && items === null ? <p>Checking what needs you…</p> : null}
      {Array.isArray(items) && items.length === 0 ? (
        <p>Nothing right now — every key, connection and setting the morning run needs is in place.</p>
      ) : null}
      {Array.isArray(items) && items.length ? (
        <ul style={{ margin: 0, paddingLeft: 18 }}>
          {items.map((item) => (
            <li key={item.id} style={{ marginBottom: 8 }}>
              <strong>{item.title}</strong>{" "}
              <span style={{ color: KIND_COLOR[item.kind] || "#555", fontSize: 12 }}>
                ({KIND_LABEL[item.kind] || item.kind})
              </span>
              <div style={{ color: "#555" }}>{item.why}</div>
              {item.kind === "connection" && item.id === "connection-ebay" ? (
                <button
                  type="button"
                  onClick={() => window.dispatchEvent(new CustomEvent("buddy-browser-start"))}
                  style={{ marginRight: 10, padding: "5px 9px", borderRadius: 6, cursor: "pointer" }}
                >
                  Let Buddy do it
                </button>
              ) : null}
              {item.actionUrl ? <a href={item.actionUrl}>Open</a> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
