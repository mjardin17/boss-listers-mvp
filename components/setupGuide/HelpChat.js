import { useState } from "react";
import { authedFetch } from "../../lib/clientAuth";

// Help chat panel. Sends the question to /api/setup/help. The server refuses
// anything that looks like a password or key and never forwards it. This
// component never shows or asks for secrets.
export default function HelpChat({ stepId, helpAvailable }) {
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState(null);

  async function send(e) {
    e.preventDefault();
    const text = question.trim();
    if (!text || busy) return;
    setBusy(true);
    setReply(null);
    try {
      const res = await authedFetch("/api/setup/help", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: text, stepId }),
      });
      const data = await res.json();
      setReply({ ok: res.ok && data.ok !== false, text: data.answer || data.error || "No answer came back. Try again." });
      if (res.ok) setQuestion("");
    } catch {
      setReply({ ok: false, text: "The help chat couldn't be reached. The steps on this page still apply." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel" style={{ padding: 16, marginTop: 16 }} aria-labelledby="help-heading">
      <h2 id="help-heading" style={{ fontSize: 16, margin: "0 0 6px" }}>
        Ask a question
      </h2>
      <p style={{ fontSize: 13, color: "#4b5563", margin: "0 0 10px" }}>
        Don't type passwords, tokens or keys here. Paste them only into the matching field on the Connected accounts page.
        {!helpAvailable && " The full chat isn't turned on for this install, so you'll get the plain answers for common questions."}
      </p>
      <form onSubmit={send} style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <label style={{ flex: "1 1 260px" }}>
          <span className="sr-only" style={{ position: "absolute", left: -9999 }}>Your question</span>
          <input
            type="text"
            value={question}
            maxLength={500}
            placeholder="For example: how do I connect eBay?"
            onChange={(e) => setQuestion(e.target.value)}
            style={{ width: "100%", padding: 8 }}
          />
        </label>
        <button type="submit" className="nav-link" disabled={busy || !question.trim()}>
          {busy ? "Thinking…" : "Ask"}
        </button>
      </form>
      {reply && (
        <p role="status" style={{ marginTop: 10, fontSize: 14, color: reply.ok ? "#111827" : "#92400e" }}>
          {reply.text}
        </p>
      )}
    </section>
  );
}
