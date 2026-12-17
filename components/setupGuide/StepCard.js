import Link from "next/link";

const STATUS = {
  done: { label: "Done", color: "#16a34a" },
  needs_attention: { label: "Needs attention", color: "#d97706" },
  todo: { label: "To do", color: "#6b7280" },
};

export function StatusPill({ status }) {
  const meta = STATUS[status] || STATUS.todo;
  return (
    <span style={{ background: meta.color, color: "#fff", borderRadius: 999, padding: "2px 10px", fontSize: 12, fontWeight: 600, whiteSpace: "nowrap" }}>
      {meta.label}
    </span>
  );
}

// One step of the guide. Shows what to do, where to tap, what is still
// missing (with the place to fix it), and the one button for this step.
export default function StepCard({ step, isCurrent, busy, switchOn, onToggleSwitch, onRunSync, syncNote }) {
  return (
    <article className="panel" id={`step-${step.id}`} style={{ padding: 16, marginBottom: 12, border: isCurrent ? "2px solid #2563eb" : undefined }}>
      <header style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <strong>
          {step.order}. {step.title}
        </strong>
        <StatusPill status={step.status} />
      </header>

      {(isCurrent || step.status !== "done") && (
        <>
          <p style={{ fontSize: 14, margin: "8px 0" }}>{step.what}</p>
          <p style={{ fontSize: 14, margin: "8px 0" }}>
            <strong>Where:</strong> {step.where.label}.<br />
            <strong>What to tap:</strong> {step.tap}
          </p>
        </>
      )}

      {step.blockers.length > 0 && (
        <ul style={{ margin: "8px 0", paddingLeft: 18, fontSize: 13, color: "#92400e" }}>
          {step.blockers.map((b, i) => (
            <li key={`${b.kind}-${i}`} style={{ marginBottom: 4 }}>
              {b.message}
              {b.where && b.where.href !== step.where.href && (
                <>
                  {" "}
                  <Link href={b.where.href}>Open {b.where.label}</Link>
                </>
              )}
            </li>
          ))}
        </ul>
      )}

      {step.note && <p style={{ fontSize: 13, color: "#4b5563", margin: "6px 0" }}>{step.note}</p>}

      {step.id === "auto_sync" && (
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginTop: 8 }}>
          <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 14 }}>
            <input type="checkbox" checked={Boolean(switchOn)} disabled={busy} onChange={(e) => onToggleSwitch(e.target.checked)} />
            Automatic stock sync
          </label>
          <button type="button" className="nav-link" disabled={busy || !switchOn} onClick={onRunSync}>
            Run first sync
          </button>
          {syncNote && <span style={{ fontSize: 13 }}>{syncNote}</span>}
        </div>
      )}

      {step.status !== "done" && step.id !== "auto_sync" && (
        <p style={{ marginTop: 10 }}>
          <Link className="nav-link" href={step.where.href}>
            Open {step.where.label}
          </Link>
        </p>
      )}
    </article>
  );
}
