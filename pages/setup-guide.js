// pages/setup-guide.js
// The Setup Guide: a helper that walks a new customer through the whole
// setup, one step at a time. Every "done" comes from the server's real
// checks (GET /api/setup/status). This page only displays that state and
// sends the customer to the right page.

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { requireSession, authedFetch } from "../lib/clientAuth";
import StepCard from "../components/setupGuide/StepCard";
import TrialBanner from "../components/setupGuide/TrialBanner";
import HelpChat from "../components/setupGuide/HelpChat";

export default function SetupGuidePage() {
  const [state, setState] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [syncNote, setSyncNote] = useState("");

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await authedFetch("/api/setup/status");
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "Could not load your setup.");
      setState(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!requireSession()) return;
    refresh();
  }, [refresh]);

  async function toggleSwitch(enabled) {
    setBusy(true);
    setError("");
    setSyncNote("");
    try {
      const res = await authedFetch("/api/setup/auto-sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "Could not change the sync switch.");
      setState(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function runFirstSync() {
    setBusy(true);
    setError("");
    setSyncNote("Syncing…");
    try {
      const res = await authedFetch("/api/setup/first-sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setSyncNote("");
        throw new Error(data.error || "The first sync didn't finish.");
      }
      setSyncNote(data.message || "Sync finished.");
      await refresh();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const switchOn = Boolean(state && state.autoSync && state.autoSync.enabled);

  return (
    <div className="app-shell">
      <header className="topbar">
        <div>
          <p className="eyebrow">Boss Listers</p>
          <h1>Setup guide</h1>
        </div>
        <nav>
          <Link className="nav-link" href="/connected-accounts">Connected accounts</Link>
          <Link className="nav-link" href="/orders">Orders</Link>
        </nav>
      </header>

      {error && <p role="alert" style={{ color: "#dc2626" }}>{error}</p>}
      {loading && !state && <p>Checking your setup…</p>}

      {state && (
        <>
          <p style={{ fontSize: 15 }}>
            <strong>{state.completed} of {state.total}</strong> steps done.{" "}
            {state.currentStepId ? "Start with the step marked as your next one." : "Everything is set up."}
          </p>
          <TrialBanner trial={state.trial} plans={state.plans || []} />

          {state.steps.map((step) => (
            <StepCard
              key={step.id}
              step={step}
              isCurrent={step.id === state.currentStepId}
              busy={busy}
              switchOn={switchOn}
              onToggleSwitch={toggleSwitch}
              onRunSync={runFirstSync}
              syncNote={step.id === "auto_sync" ? syncNote : ""}
            />
          ))}

          <p style={{ fontSize: 13, color: "#4b5563" }}>
            <button type="button" className="nav-link" disabled={loading || busy} onClick={refresh}>
              {loading ? "Checking…" : "Check again"}
            </button>{" "}
            Each step is checked against your real account, sites and listings.
          </p>

          <HelpChat stepId={state.currentStepId} helpAvailable={state.helpAvailable} />
        </>
      )}
    </div>
  );
}
