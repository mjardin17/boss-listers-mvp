import { useEffect, useState } from "react";
import { authedFetch } from "../lib/clientAuth";

// Prepared buyer replies from the Morning Run and the Inbox, across every
// connected channel, each ready for one-tap Send or Edit. The send still goes
// through the standard approve-then-send guards, so nothing reaches a buyer
// without this page's buttons being pressed.
export default function BuddyMessages() {
  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [drafts, setDrafts] = useState({});
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  async function load() {
    try {
      const r = await authedFetch("/api/buddy/messages");
      const j = await r.json();
      if (!r.ok || !j.ok) throw Error(j.error || "Messages could not be loaded.");
      setItems(j.messages?.items || []);
      setTotal(j.messages?.total || 0);
      setDrafts(Object.fromEntries((j.messages?.items || []).map((item) => [item.id, item.body])));
    } catch (e) {
      setNotice(e.message || "Messages could not be loaded.");
    }
  }
  useEffect(() => {
    load();
  }, []);
  async function decide(action, item, body) {
    setBusy(item.id);
    setNotice("");
    try {
      const confirmation = action === "approve" ? "APPROVE" : action === "send" ? "SEND" : "";
      const r = await authedFetch("/api/assistant/decision", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, draftId: item.id, body, confirmation }),
      });
      const j = await r.json();
      if (!r.ok || !j.ok) throw Error(j.error || "That did not go through.");
      setNotice(j.message || "Done.");
      if (action === "send") await load();
      else setDrafts((old) => ({ ...old, [item.id]: j.draft?.body ?? body }));
    } catch (e) {
      setNotice(e.message || "That did not go through.");
    } finally {
      setBusy("");
    }
  }
  async function sendOne(item) {
    const body = (drafts[item.id] ?? item.body).trim();
    // Approve the exact words shown, then send them — the standard two-step
    // guard, driven by this one tap.
    await decide("approve", item, body);
    await decide("send", item, body);
  }
  return (
    <section
      id="messages"
      aria-label="Buyer messages ready to send"
      style={{
        marginTop: 24,
        padding: 16,
        border: "1px solid #34445d",
        borderRadius: 12,
        background: "#111b2a",
      }}
    >
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 12,
          flexWrap: "wrap",
        }}
      >
        <h2 style={{ marginTop: 0 }}>Buyer messages — ready to send</h2>
        <button onClick={load}>Refresh</button>
      </div>
      <p>
        Drafted replies for unanswered buyer messages on{" "}
        {items.length ? "every connected channel" : "your connected channels"}. Send posts the exact words
        shown; Edit saves your words as a draft you approve next. Nothing sends without your tap.
      </p>
      {notice && (
        <p role="status" style={{ fontSize: 13, whiteSpace: "pre-wrap" }}>
          {notice}
        </p>
      )}
      {!items.length && (
        <p>
          {total
            ? `${total} waiting conversation${total === 1 ? "" : "s"} have no draft yet — open the Inbox and pick “Draft reply”.`
            : "No unanswered buyer messages right now."}
        </p>
      )}
      {items.map((item) => (
        <article key={item.id} style={{ borderTop: "1px solid #28364a", padding: "12px 0" }}>
          <b>
            {item.storeLabel} · {item.subject}
          </b>
          <div style={{ color: "#9fb0c7", fontSize: 13 }}>
            {item.itemTitle || "listing not identified"} · waiting{" "}
            {item.waitingHours == null ? "?" : Math.round(item.waitingHours)}h ·{" "}
            {item.status === "approved" ? "approved" : "draft"}
          </div>
          <textarea
            aria-label={`Reply draft for ${item.subject}`}
            rows={4}
            value={drafts[item.id] ?? item.body}
            onChange={(e) => setDrafts((old) => ({ ...old, [item.id]: e.target.value }))}
            style={{
              width: "100%",
              boxSizing: "border-box",
              padding: 10,
              background: "#0c121c",
              color: "#fff",
              border: "1px solid #34445d",
              borderRadius: 6,
              marginTop: 6,
            }}
          />
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
            <button disabled={busy === item.id} onClick={() => sendOne(item)}>
              {busy === item.id ? "Sending…" : item.canSend ? "Send" : "Copy and send by hand"}
            </button>
            <button
              disabled={busy === item.id}
              onClick={() => decide("save", item, (drafts[item.id] ?? item.body).trim())}
            >
              Save edit
            </button>
            <button disabled={busy === item.id} onClick={() => decide("discard", item, "")}>
              Discard
            </button>
            {item.openUrl && (
              <a
                href={item.openUrl}
                target="_blank"
                rel="noreferrer"
                style={{ color: "#f3c969", alignSelf: "center" }}
              >
                Open on the site →
              </a>
            )}
          </div>
          {!item.canSend && (
            <p style={{ color: "#9fb0c7", fontSize: 12 }}>
              This channel has no send API in the app. Copy the words and send them there — the draft keeps
              the listing details straight.
            </p>
          )}
        </article>
      ))}
    </section>
  );
}
