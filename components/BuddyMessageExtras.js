// What sits under one Buddy message: how it ended, what was checked, and what
// Josh can tap next. Shared by every chat screen so they all look the same.
import BuddyPageLinks from "./BuddyPageLinks";
import BuddyBuilderApproval from "./BuddyBuilderApproval";
import { setMessages } from "../lib/buddy/chatClient";

export default function BuddyMessageExtras({ message }) {
  if (message.role === "user") return null;
  return (
    <>
      {message.note && <div style={{ fontSize: 13, color: "#6fbf8e", marginTop: 4 }}>{message.note}</div>}
      <BuddyPageLinks links={message.links} />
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
