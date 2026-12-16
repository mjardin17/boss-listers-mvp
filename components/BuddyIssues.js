import { useEffect, useState } from "react";
import { authedFetch } from "../lib/clientAuth";

// The returns, cases and negative feedback the daily watch flagged, with what
// to do and the deadline, plus the warnings that are true right now (no carrier
// scan at 24/72 hours, deadlines at 48/24/6 hours). Resolving happens in
// Seller Hub; this page only points the way and never answers anything for you.
export default function BuddyIssues() {
  const [feed, setFeed] = useState({ items: [], warnings: [] });
  const [notice, setNotice] = useState("");
  useEffect(() => {
    (async () => {
      try {
        const r = await authedFetch("/api/buddy/issues");
        const j = await r.json();
        if (!r.ok || !j.ok) throw Error(j.error || "The watch list could not be loaded.");
        setFeed({ items: j.issues?.items || [], warnings: j.issues?.warnings || [] });
      } catch (e) {
        setNotice(e.message || "The watch list could not be loaded.");
      }
    })();
  }, []);
  const issues = feed.items;
  return (
    <section
      id="issues"
      aria-label="Returns, cases and feedback"
      style={{
        marginTop: 24,
        padding: 16,
        border: "1px solid #34445d",
        borderRadius: 12,
        background: "#111b2a",
      }}
    >
      <h2 style={{ marginTop: 0 }}>Returns, cases & feedback watch</h2>
      <p>
        Flagged the day the Morning Run saw them, once each. Act in Seller Hub before the deadline; nothing
        here refunds or replies for you.
      </p>
      {notice && <p role="status">{notice}</p>}
      {feed.warnings.length > 0 && (
        <div aria-label="Time-critical warnings" style={{ border: "1px solid #a8763a", background: "#241c11", borderRadius: 10, padding: 12, marginBottom: 14 }}>
          <b>Time-critical now</b>
          {feed.warnings.map((w) => (
            <article key={w.key || w.id} style={{ borderTop: "1px solid #4a3b21", padding: "10px 0" }}>
              <b>{w.label}</b>
              <p style={{ whiteSpace: "pre-wrap", margin: "6px 0" }}>{w.text}</p>
              {w.url && (
                <a href={w.url} target="_blank" rel="noreferrer" style={{ color: "#f3c969" }}>
                  Open in Seller Hub →
                </a>
              )}
            </article>
          ))}
        </div>
      )}
      {!issues.length && (
        <p>No returns, cases or negative feedback on record. The watch checks again with each Morning Run.</p>
      )}
      {issues.map((issue) => (
        <article key={issue.id} style={{ borderTop: "1px solid #28364a", padding: "12px 0" }}>
          <b>
            {issue.label} ·{" "}
            {issue.title || (issue.itemId ? `eBay item ${issue.itemId}` : `#${issue.externalId}`)}
          </b>
          <div style={{ color: "#9fb0c7", fontSize: 13 }}>
            flagged {issue.firstSeen} · status {issue.status}
            {issue.deadline ? ` · respond by ${issue.deadline}` : " · no due date returned"}
          </div>
          {issue.text && <p style={{ whiteSpace: "pre-wrap" }}>“{issue.text}”</p>}
          <p style={{ whiteSpace: "pre-wrap" }}>{issue.action}</p>
          {issue.openUrl && (
            <a href={issue.openUrl} target="_blank" rel="noreferrer" style={{ color: "#f3c969" }}>
              Open in Seller Hub →
            </a>
          )}
        </article>
      ))}
    </section>
  );
}
