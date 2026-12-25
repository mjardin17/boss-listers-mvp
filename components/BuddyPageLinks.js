// Tap buttons for pages Buddy suggests. Buddy never moves Josh by itself unless
// he clearly asked to go somewhere; everything else is one of these.
import { useRouter } from "next/router";
import { safePath } from "../lib/buddy/pageTrail";

export default function BuddyPageLinks({ links }) {
  const router = useRouter();
  const safe = (Array.isArray(links) ? links : []).filter((item) => item?.label && safePath(item.path));
  if (!safe.length) return null;
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 8 }}>
      {safe.map((item) => (
        item.path.startsWith("https://") ? <a key={item.path} href={item.path} target="_blank" rel="noreferrer" style={{ minHeight: 44, display: "inline-flex", alignItems: "center", border: "1px solid #e0a84a", borderRadius: 999, padding: "9px 16px", background: "#0e1522", color: "#f1e9d6", fontSize: 15, fontWeight: 600, textDecoration: "none" }}>{item.label}</a> : <button
          key={item.path}
          type="button"
          onClick={() => router.push(item.path)}
          style={{ minHeight: 44, border: "1px solid #e0a84a", borderRadius: 999, padding: "9px 16px", background: "#0e1522", color: "#f1e9d6", fontSize: 15, fontWeight: 600, cursor: "pointer" }}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
