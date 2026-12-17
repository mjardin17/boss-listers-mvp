import Link from "next/link";

// Shows the free-trial count. Warns before the last action, and when the
// trial is used up, lists the plan choices in plain words. Data only: the
// rules come from the server (lib/trial/trialPolicy.js).
export default function TrialBanner({ trial, plans = [] }) {
  if (!trial || !trial.metered) return null;
  const exhausted = trial.exhausted;
  const warn = trial.lastAction;
  const color = exhausted ? "#dc2626" : warn ? "#d97706" : "#2563eb";
  return (
    <section className="panel" style={{ borderLeft: `4px solid ${color}`, padding: 14, marginBottom: 16 }} aria-live="polite">
      <strong style={{ color }}>
        {exhausted ? "Free trial used up" : warn ? "Last free action" : "Free trial"}
      </strong>
      <p style={{ margin: "6px 0", fontSize: 14 }}>{trial.message}</p>
      <p style={{ margin: 0, fontSize: 12, color: "#6b7280" }}>
        Counts real jobs only: a listing saved, a listing posted live, or a stock sync. Reading your data is always free.
      </p>
      {exhausted && plans.length > 0 && (
        <ul style={{ margin: "10px 0 0", paddingLeft: 18, fontSize: 14 }}>
          {plans.map((plan) => (
            <li key={plan.id} style={{ marginBottom: 6 }}>
              <strong>{plan.label}.</strong> {plan.detail}
            </li>
          ))}
        </ul>
      )}
      {exhausted && (
        <p style={{ margin: "10px 0 0", fontSize: 13 }}>
          <Link href="/orders">Open your orders</Link> or <Link href="/connected-accounts">your connected accounts</Link>. You can still read them.
        </p>
      )}
    </section>
  );
}
