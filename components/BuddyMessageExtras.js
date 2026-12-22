// What sits under one Buddy message: how it ended, what was checked, and what
// Josh can tap next. Shared by every chat screen so they all look the same.
import BuddyPageLinks from "./BuddyPageLinks";
import BuddyBuilderApproval from "./BuddyBuilderApproval";
import { setMessages, useBuddyChat } from "../lib/buddy/chatClient";

const OUTCOME = {
  answered: ["Answered", "#6fbf8e"],
  done: ["Done", "#6fbf8e"],
  // Says "Sent" only when the PC has confirmed the Lounge took it.
  lounge: ["Lounge job", "#e0a84a"],
  needs_ok: ["Needs your OK", "#e0a84a"],
  failed: ["Not done", "#e8917f"],
};
const tap = { minHeight: 44, border: "1px solid #e0a84a", borderRadius: 999, padding: "9px 16px", background: "#0e1522", color: "#f1e9d6", fontSize: 15, fontWeight: 600, cursor: "pointer" };

export default function BuddyMessageExtras({ message, onSend, busy }) {
  const { tasks } = useBuddyChat();
  if (message.role === "user") return null;
  const task = message.outcome === "lounge" ? tasks.find((item) => item.id === message.taskId) : null;
  const [word, color] = task?.status === "saved" ? ["Saved, waiting for the Lounge", "#e0a84a"] : task ? ["Sent to Lounge", "#e0a84a"] : OUTCOME[message.outcome] || [];
  return (
    <>
      {message.data && <div style={{ marginTop: 6, padding: "9px 12px", borderRadius: 10, background: "#0e1522", color: "#f1e9d6", fontSize: 14, lineHeight: 1.45, whiteSpace: "pre-wrap" }}>{message.data}</div>}
      {word && (
        <div style={{ fontSize: 13, color: "#8e9db3", marginTop: 4 }}>
          <strong style={{ color }}>{word}</strong>
          {task && task.status !== "saved" ? ` · ${{ open: `open, for ${task.who}`, done: "finished", failed: "came back not done" }[task.status]}` : ""}
          {message.checked?.length ? ` · checked ${message.checked.join(", ")}` : ""}
        </div>
      )}
      {message.note && <div style={{ fontSize: 13, color: "#e0a84a", marginTop: 4 }}>{message.note}</div>}
      <BuddyPageLinks links={message.links} />
      {message.retry && onSend && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 8 }}>
          <button type="button" disabled={busy} onClick={() => onSend(message.retry)} style={tap}>Try again</button>
          {message.offerLounge && <button type="button" disabled={busy} onClick={() => onSend(`Send this to the Lounge: ${message.retry}`)} style={tap}>Send to the Lounge</button>}
        </div>
      )}
      {message.builderApproval && (
        <BuddyBuilderApproval
          approval={message.builderApproval}
          onState={(state, text) => setMessages((list) => list.map((m) => (m.id === message.id ? { ...m, builderApproval: { ...m.builderApproval, state, message: text } } : m)))}
        />
      )}
    </>
  );
}

/** "Clear chat", with a plain question first. */
export function ClearChatButton({ onClear, style }) {
  return (
    <button
      type="button"
      onClick={async () => {
        if (!window.confirm("Clear this chat on every device? Open cards are removed without running.")) return;
        const problem = await onClear();
        if (problem) window.alert(problem);
      }}
      style={style}
    >
      Clear chat
    </button>
  );
}
