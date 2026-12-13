import { useEffect, useState } from "react";
import { authedFetch } from "../lib/clientAuth";

const KIND_LABEL = { connection: "reconnect", key: "missing key", setting: "setting" };
const KIND_COLOR = { connection: "#b3541e", key: "#8a6d1a", setting: "#1e5e8a" };

/** The single "what still needs Josh" list: keys, reconnects and settings. */
export default function BuddyNeedsJosh() {
  const [items, setItems] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    authedFetch("/api/buddy/needs-josh")
      .then((data) => {
        if (!alive) return;
        if (data?.ok) setItems(data.items || []);
        else setError(data?.error || "Could not load the needs-you list.");
      })
      .catch(() => alive && setError("Could not load the needs-you list."));
    return () => {
      alive = false;
    };
  }, []);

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
              {item.actionUrl ? <a href={item.actionUrl}>Open</a> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
