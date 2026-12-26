"use client";

// Key Station: Buddy's browser, live, with a plain step list beside it.
// The assistant walks sign-in / sign-up pages and fills only non-secret
// fields from saved settings. Passwords come only from the vault. When a
// page needs a password, one-time code, robot check, payment, terms, or
// consent, the step list stops at a big "Your turn" banner — Josh types
// or clicks it himself in this same window (phone-friendly over the
// Tailscale link), then taps "Done, continue". Screenshots refresh every
// second and are hidden/blurred on password pages.

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/router";
import { authedFetch, requireSession } from "../lib/clientAuth";
import { KEY_STATION_SITES, getKeyStationSite, normalizeKeyStationMode } from "../lib/keyStationSites";

const MODES = [
  { id: "signin", label: "Sign in" },
  { id: "signup", label: "Create account" },
  { id: "reconnect", label: "Reconnect" },
];

export default function KeyStationPage() {
  const router = useRouter();
  const [status, setStatus] = useState(null);
  const [error, setError] = useState("");
  const [siteId, setSiteId] = useState("ebay");
  const [mode, setMode] = useState("signin");
  const [typing, setTyping] = useState("");
  const [busy, setBusy] = useState(false);
  const imageRef = useRef(null);
  const startedRef = useRef(false);
  const ebayCompleting = useRef(false);

  const request = useCallback(async (action, extra = {}) => {
    const res = await authedFetch("/api/buddy/key-station", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, ...extra }),
    });
    const result = await res.json().catch(() => ({}));
    if (!res.ok || !result.ok) throw new Error(result.error || "The Key Station could not do that step.");
    return result;
  }, []);

  const load = useCallback(async () => {
    try {
      const res = await authedFetch("/api/buddy/key-station");
      const result = await res.json().catch(() => ({}));
      if (!res.ok || !result.ok) return;
      setStatus(result);
      // eBay handoff (same as BuddyBrowser): the code came back to the
      // browser; save it from this signed-in page with Josh's own session,
      // then let the station run its live check + Working mark.
      if (result.callback?.code && result.kind === "ebay-oauth" && !ebayCompleting.current) {
        ebayCompleting.current = true;
        try {
          const saved = await authedFetch("/api/channels/ebay/callback", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ code: result.callback.code }),
          });
          const savedJson = await saved.json().catch(() => ({}));
          if (!saved.ok || !savedJson.ok) throw new Error(savedJson.error || "eBay did not save the connection.");
          const done = await request("complete-ebay");
          setStatus((prev) => ({ ...prev, ...done }));
        } catch (e) {
          setError(e.message || "eBay returned, but the connection could not be finished. Tap Reconnect on Connections to try again.");
        }
      }
    } catch {
      // Polling keeps trying; the error line appears on the next action.
    }
  }, [request]);

  useEffect(() => {
    if (!requireSession(window.location.pathname + window.location.search)) return;
    load();
    const timer = setInterval(load, 1000);
    return () => clearInterval(timer);
  }, [load]);

  // One tap from an alert (or a Connections row) lands here already on
  // that site's job: ?site=…&mode=reconnect starts it once.
  useEffect(() => {
    if (!router.isReady || startedRef.current) return;
    if (!requireSession(window.location.pathname + window.location.search)) return;
    const site = typeof router.query.site === "string" ? router.query.site : "";
    const modeParam = typeof router.query.mode === "string" ? router.query.mode : "";
    if (!site) return;
    const found = getKeyStationSite(site);
    if (!found) return;
    startedRef.current = true;
    setSiteId(found.id);
    const nextMode = normalizeKeyStationMode(modeParam || "reconnect");
    setMode(nextMode);
    if (["paste-key", "not-used"].includes(found.kind)) return;
    setBusy(true);
    request("start", { siteId: found.id, mode: nextMode })
      .then(() => load())
      .catch((e) => setError(e.message || "The Key Station could not start that job."))
      .finally(() => setBusy(false));
  }, [router.isReady, router.query.site, router.query.mode, request, load]);

  async function act(action, extra) {
    setError("");
    setBusy(true);
    try {
      await request(action, extra);
      await load();
    } catch (e) {
      setError(e.message || "That step could not finish.");
    } finally {
      setBusy(false);
    }
  }

  function clickImage(event) {
    if (!imageRef.current || status?.mode_control !== "human") return;
    const rect = imageRef.current.getBoundingClientRect();
    act("click", { x: event.clientX - rect.left, y: event.clientY - rect.top, width: rect.width, height: rect.height });
  }

  async function sendTyping(event) {
    event.preventDefault();
    if (!typing) return;
    const value = typing;
    setTyping("");
    await act("type", { text: value });
  }

  const site = getKeyStationSite(siteId);
  const active = !!status?.active;
  const waiting = status?.waitingForYou || (status?.stage === "paused" && status?.mode_control === "human" ? status.message : null);
  const steps = status?.steps || [];
  const browserShut = !active && !status?.finished;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div>
          <p className="eyebrow">Boss Listers</p>
          <h1>Key Station</h1>
        </div>
        <nav>
          <Link className="nav-link" href="/connected-accounts">Connections</Link>
          <Link className="nav-link" href="/command">Command</Link>
          <Link className="nav-link" href="/stock">Stock</Link>
        </nav>
      </header>

      <p className="panel-sub">
        Buddy opens the sign-in or sign-up page in its own browser window below and walks through it with you.
        Buddy fills only shop name, business name, category, and your public contact line from saved settings.
        A password only ever comes from your vault. One-time codes, robot checks, payment, terms, and consent always wait for YOU.
        Nothing you type is logged or saved by Buddy.
      </p>

      {error && <p role="alert" style={{ color: "#dc2626" }}>{error}</p>}

      <section aria-label="Choose a site" className="panel" style={{ padding: 16, marginBottom: 16 }}>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
          {KEY_STATION_SITES.map((s) => {
            const disabled = s.kind === "not-used";
            return (
              <button
                key={s.id}
                type="button"
                disabled={disabled}
                onClick={() => setSiteId(s.id)}
                aria-pressed={siteId === s.id}
                style={{
                  padding: "8px 12px", borderRadius: 8, cursor: disabled ? "default" : "pointer",
                  border: siteId === s.id ? "2px solid #b45309" : "1px solid #9ca3af",
                  background: siteId === s.id ? "#fef3c7" : "#fff", fontWeight: siteId === s.id ? 700 : 400,
                }}
              >
                {s.label}{s.kind === "not-used" ? " — Not used" : ""}
              </button>
            );
          })}
        </div>

        {site?.kind === "paste-key" ? (
          <p style={{ margin: 0 }}>
            {site.note}{" "}
            <Link href="/connected-accounts" className="nav-link">Open Connections</Link>
          </p>
        ) : site?.kind === "not-used" ? (
          <p style={{ margin: 0 }}>{site.note}</p>
        ) : (
          <>
            <p style={{ margin: "0 0 10px", color: "#4b5563", fontSize: 14 }}>{site?.note}</p>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              {MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setMode(m.id)}
                  aria-pressed={mode === m.id}
                  style={{
                    padding: "8px 12px", borderRadius: 8, cursor: "pointer",
                    border: mode === m.id ? "2px solid #b45309" : "1px solid #9ca3af",
                    background: mode === m.id ? "#fef3c7" : "#fff", fontWeight: mode === m.id ? 700 : 400,
                  }}
                >
                  {m.label}
                </button>
              ))}
              <button
                type="button"
                disabled={busy || active}
                onClick={() => act("start", { siteId, mode })}
                style={{ padding: "9px 16px", borderRadius: 8, background: "#92400e", color: "#fff", border: 0, cursor: "pointer", fontWeight: 700 }}
              >
                {busy ? "Working…" : `Start ${site?.label || ""} in Buddy's browser`}
              </button>
              {mode === "signup" && (
                <span style={{ fontSize: 13, color: "#4b5563" }}>
                  Asking here is the permission — no extra confirm. The step list shows the site and email used.
                </span>
              )}
            </div>
          </>
        )}
      </section>

      {waiting && (
        <div role="alert" style={{ background: "#fef3c7", border: "2px solid #b45309", borderRadius: 12, padding: "16px 18px", marginBottom: 16 }}>
          <strong style={{ fontSize: 22, color: "#92400e", display: "block", marginBottom: 6 }}>Your turn</strong>
          <p style={{ margin: "0 0 12px", fontSize: 16 }}>{String(waiting).replace(/^Waiting for YOU:\s*/, "")}</p>
          <p style={{ margin: "0 0 12px", fontSize: 14, color: "#78350f" }}>
            Type it or tap it yourself in the browser window below, then tap Done, continue. Buddy will check the page again and carry on.
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={() => act("continue")}
            style={{ padding: "12px 20px", borderRadius: 8, background: "#92400e", color: "#fff", border: 0, cursor: "pointer", fontWeight: 700, fontSize: 16 }}
          >
            Done, continue
          </button>
        </div>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1.6fr) minmax(260px, 1fr)", gap: 16, alignItems: "start" }}>
        <section aria-label="Buddy's browser" className="panel" style={{ padding: 16 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 10 }}>
            <strong>Buddy&rsquo;s browser {status?.siteLabel ? `— ${status.siteLabel}` : ""}</strong>
            <span style={{ fontSize: 13, color: "#4b5563" }}>
              {active ? `Control: ${status.mode_control === "human" ? "You" : "Buddy"}` : browserShut ? "Closed" : status?.stage === "done" ? "Done" : ""}
            </span>
          </div>

          {status?.message && active && (
            <p style={{ fontSize: 14, color: "#374151", marginTop: 0 }}>{status.message}</p>
          )}

          <div style={{ background: "#0b1220", borderRadius: 10, overflow: "hidden", minHeight: 220, display: "grid", placeItems: "center" }}>
            {status?.screenshot ? (
              <img
                ref={imageRef}
                src={`data:image/jpeg;base64,${status.screenshot}`}
                alt="Live view of Buddy's browser"
                onClick={clickImage}
                style={{
                  display: "block", width: "100%", height: "auto",
                  cursor: status.mode_control === "human" ? "crosshair" : "default",
                  filter: status.sensitiveBlur ? "blur(7px)" : undefined,
                }}
              />
            ) : status?.screenshotSkipped ? (
              <p style={{ color: "#fde68a", padding: 20, textAlign: "center", margin: 0 }}>
                This page asks for a password, code, or card detail, so the picture is hidden while Buddy drives.
                Tap Take over, then type it yourself below — the picture stays blurred while you type.
              </p>
            ) : (
              <p style={{ color: "#cbd5e1", padding: 20, textAlign: "center", margin: 0 }}>
                {active ? "Opening the browser…" : "Pick a site above and tap Start. Buddy's browser opens here."}
              </p>
            )}
          </div>

          {status?.screenshot && status?.sensitiveBlur && (
            <p style={{ fontSize: 13, color: "#92400e", marginBottom: 0 }}>
              Blurred on purpose — this page asks for a secret. You can still tap buttons through the blur.
            </p>
          )}

          {active && (
            <>
              <p style={{ fontSize: 12.5, color: "#6b7280", overflowWrap: "anywhere" }}>
                Address: {status.url || "Opening…"}
              </p>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
                {status.mode_control !== "human" ? (
                  <button type="button" disabled={busy} onClick={() => act("takeover")} style={{ padding: "8px 14px", borderRadius: 8, cursor: "pointer" }}>Take over</button>
                ) : (
                  <button type="button" disabled={busy} onClick={() => act("giveback")} style={{ padding: "8px 14px", borderRadius: 8, cursor: "pointer" }}>Give back to Buddy</button>
                )}
                <button type="button" disabled={busy} onClick={() => act("cancel")} style={{ padding: "8px 14px", borderRadius: 8, cursor: "pointer" }}>Close browser</button>
              </div>
              {status.mode_control === "human" && (
                <form onSubmit={sendTyping} style={{ display: "flex", gap: 8 }}>
                  <input
                    type="password"
                    autoComplete="off"
                    aria-label="Type into the browser (hidden while you type)"
                    value={typing}
                    onChange={(e) => setTyping(e.target.value)}
                    placeholder="Click a field in the browser, then type here — hidden, never saved or logged"
                    style={{ flex: 1, minWidth: 0, padding: 10, borderRadius: 7 }}
                  />
                  <button type="submit" disabled={!typing} style={{ padding: "8px 14px", borderRadius: 8, cursor: "pointer" }}>Send keys</button>
                </form>
              )}
              <p style={{ fontSize: 12.5, color: "#6b7280", marginBottom: 0 }}>
                Buddy never types passwords (except the one from your vault), one-time codes, or card numbers, and never taps pay, buy, agree, or delete.
                Robot checks are always yours to solve.
              </p>
            </>
          )}
        </section>

        <section aria-label="Step list" className="panel" style={{ padding: 16 }}>
          <strong style={{ display: "block", marginBottom: 8 }}>What Buddy is doing</strong>
          {steps.length ? (
            <ol style={{ margin: 0, paddingLeft: 20, display: "grid", gap: 7 }}>
              {steps.map((s, i) => (
                <li
                  key={`${s.at || ""}-${i}`}
                  style={{
                    fontSize: 14,
                    fontWeight: s.kind === "waiting" || /Waiting for YOU|Your turn/i.test(s.text) ? 700 : 400,
                    color: s.kind === "waiting" ? "#92400e" : undefined,
                  }}
                >
                  {s.text}
                </li>
              ))}
            </ol>
          ) : (
            <p style={{ margin: 0, color: "#6b7280", fontSize: 14 }}>No job running yet. Start one above and every plain step shows here.</p>
          )}

          {status?.vaultSaved?.saved && (
            <p style={{ fontSize: 13, color: "#166534", marginTop: 12 }}>
              Vault password saved for {status.siteLabel || "this site"} (ends …{status.vaultSaved.last4}).
            </p>
          )}

          {Array.isArray(status?.recordedSteps) && status.recordedSteps.length > 0 && (
            <details style={{ marginTop: 12 }}>
              <summary style={{ cursor: "pointer", fontSize: 14 }}>Recorded steps for {status.siteLabel || "this site"} (last time)</summary>
              <ol style={{ margin: "8px 0 0", paddingLeft: 20, display: "grid", gap: 5 }}>
                {status.recordedSteps.map((text, i) => (
                  <li key={i} style={{ fontSize: 13, color: "#4b5563" }}>{text}</li>
                ))}
              </ol>
            </details>
          )}

          {status?.stage === "done" && (
            <p role="status" style={{ marginTop: 12, padding: 10, background: "#dcfce7", borderRadius: 8, fontSize: 14 }}>
              {status.message || "Done. Check Connections — it should show Working."}{" "}
              <Link href="/connected-accounts" className="nav-link">Open Connections</Link>
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
