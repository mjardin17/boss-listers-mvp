import { useState } from "react";
import { authedFetch } from "../lib/clientAuth";

/** A specific, one-press confirmation for a money/upgrade/merge/delete builder request. */
export default function BuddyBuilderApproval({ approval, onState }) {
  // Kept with the saved chat, so a prompt already sent is never offered again.
  const [state, setState] = useState(approval?.state === "working" ? "failed" : approval?.state || "ask");
  const [message, setMessage] = useState(approval?.state === "working" ? "I did not see this finish. Check the builder before asking again." : approval?.message || "");
  if (!approval) return null;
  const settle = (next, text) => { setState(next); setMessage(text); onState?.(next, text); };

  async function approve() {
    if (state !== "ask") return;
    settle("working", "Sending exactly this prompt. Buddy will not click Upgrade.");
    try {
      const response = await authedFetch("/api/buddy/builders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "run", chatId: approval.chatId, prompt: approval.prompt, approved: true }),
      });
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error(result.message || result.error || "Buddy could not send that prompt.");
      settle(result.builderOk === false ? "failed" : "done", result.message || result.summary || `${approval.chatName} has replied.`);
    } catch (error) {
      settle("failed", error.message || "Buddy could not send that prompt.");
    }
  }

  function cancel() {
    settle("cancelled", "Okay, Buddy did not send the prompt.");
  }

  return (
    <article style={{ marginTop: 10, padding: 12, border: "1px solid #d6a441", borderRadius: 8, background: "#172235" }}>
      <b>Josh’s OK needed · {approval.chatName}</b>
      <p>{approval.reason}</p>
      <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", padding: 10, background: "#101827", borderRadius: 6 }}>{approval.prompt}</pre>
      <p>Buddy will not click Upgrade, even after you approve sending this prompt.</p>
      {state === "ask" && <>
        <button onClick={approve}>Yes — send this exact prompt</button>
        <button onClick={cancel} style={{ marginLeft: 8 }}>No — don’t send it</button>
      </>}
      {state !== "ask" && <p role="status">{message}</p>}
    </article>
  );
}
