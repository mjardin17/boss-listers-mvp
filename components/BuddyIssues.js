import { useEffect, useState } from "react";
import { authedFetch } from "../lib/clientAuth";

// The returns, cases and negative feedback the daily watch flagged, with what
// to do and the deadline. Resolving happens in Seller Hub; this page only
// points the way and never answers anything for you.
export default function BuddyIssues() {
  const [issues, setIssues] = useState([]);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    (async () => {
      try {
        const r = await authedFetch("/api/buddy/issues");
        const j = await r.json();
        if (!r.ok || !j.ok) throw Error(j.error || "The watch list could not be loaded.");
        setIssues(j.issues?.items || []);
      } catch (e) {
        setNotice(e.message || "The watch list could not be loaded.");
      }
    })();
  }, []);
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
