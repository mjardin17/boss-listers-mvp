import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { requireSession, authedFetch } from "../lib/clientAuth";
import ReconnectBanner from "../components/ReconnectBanner";

// Sign-in hub: one "Sign in once" screen for every site Joshua uses, sharing
// the same site list (config/sites.json) as Shelfline.
// Shows per-site sign-in status, lets Joshua open Buddy's browser to a site's
// login page ("Sign in"), and re-checks sites one at a time ("Check all").
// Never stores, logs, reads, sends, or asks for passwords — Joshua types his
// password himself on the site's own login page in Buddy's browser.
const STATUS_META = {
  signed_in: { label: "Signed in", color: "#16a34a" },
  signed_out: { label: "Sign in again", color: "#d97706" },
  never_checked: { label: "Not checked", color: "#6b7280" },
  check_failed: { label: "Check failed", color: "#dc2626" },
};

function statusPill(status) {
  const meta = STATUS_META[status] || STATUS_META.never_checked;
  return (
    <span style={{
      background: meta.color, color: "#fff", borderRadius: 999,
      padding: "2px 10px", fontSize: 12, fontWeight: 600, whiteSpace: "nowrap",
    }}>
      {meta.label}
    </span>
  );
}

function groupLabel(group) {
  const labels = {
    marketplace: "Marketplace",
    social: "Social",
    ai: "AI",
    infrastructure: "Infrastructure",
    other: "Other",
  };
  return labels[group] || group;
}

export default function SigninPage() {
  const [sites, setSites] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState({});
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const loadSites = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await authedFetch("/api/signin/sites");
      const data = await response.json();
      if (!data.ok || !data.sites) throw new Error(data.error || "Could not load sites.");
      setSites(data.sites);
    } catch (err) {
      setError(err.message || "Could not load sites.");
      setSites([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!requireSession()) return;
    loadSites();
  }, [loadSites]);

  const checkOne = useCallback(async (site) => {
    setBusy((prev) => ({ ...prev, [site.id]: "checking" }));
    setError("");
    try {
      const response = await authedFetch("/api/signin/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ siteId: site.id }),
      });
      const data = await response.json();
      if (!data.ok) throw new Error(data.error || "Check failed.");
      setSites((prev) => prev.map((s) => (s.id === site.id ? { ...s, status: data.status, lastChecked: data.lastChecked } : s)));
      setNotice(`${site.name}: ${data.detail}`);
    } catch (err) {
      setError(err.message || `Could not check ${site.name}.`);
    } finally {
      setBusy((prev) => ({ ...prev, [site.id]: null }));
    }
  }, []);

  const checkAll = useCallback(async () => {
    setLoading(true);
    setError("");
    setNotice("");
    try {
      const response = await authedFetch("/api/signin/check-all", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });
      const data = await response.json();
      if (!data.ok) throw new Error(data.error || "Check all failed.");
      setSites((prev) =>
        prev.map((s) => {
          const result = data.results.find((r) => r.siteId === s.id);
          return result ? { ...s, status: result.status, lastChecked: result.lastChecked } : s;
        })
      );
      setNotice(`Checked ${data.checked} sites — ${data.signedIn} signed in, ${data.signedOut} signed out, ${data.failed} could not be confirmed.`);
    } catch (err) {
      setError(err.message || "Could not check all sites.");
    } finally {
      setLoading(false);
    }
  }, []);

  const handleSignoutEverywhere = useCallback(async () => {
    if (!confirm("Sign out everywhere? This clears the Buddy browser profile and all saved site sessions, and resets every site status. Sign in to each site again in the browser. No passwords are stored; nothing is lost except signed-in state.")) return;
    setBusy((prev) => ({ ...prev, everywhere: "signing-out" }));
    setError("");
    try {
      const response = await authedFetch("/api/signin/signout-everywhere", { method: "POST" });
      const data = await response.json();
      if (!data.ok) throw new Error(data.error || "Sign out everywhere failed.");
      setSites((prev) => prev.map((s) => ({ ...s, status: "never_checked", lastChecked: null })));
      setNotice(`Signed out everywhere: ${data.cleared} site statuses cleared, ${data.expired} "sign in again" banners posted, Buddy's browser profile ${data.profileCleared ? "cleared" : "was already empty"}.`);
    } catch (err) {
      setError(err.message || "Could not sign out everywhere.");
    } finally {
      setBusy((prev) => ({ ...prev, everywhere: null }));
    }
  }, []);

  const handleSignIn = useCallback(async (site) => {
    setBusy((prev) => ({ ...prev, [site.id]: "signing-in" }));
    setError("");
    try {
      const response = await authedFetch("/api/signin/browser", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ siteId: site.id }),
      });
      const data = await response.json();
      if (!data.ok) throw new Error(data.error || "Could not open Buddy's browser.");
      setNotice(`Buddy's browser is opening ${site.name}. Sign in on the site's own login page — Joshua types the password himself, Buddy never sees it.`);
    } catch (err) {
      setError(err.message || `Could not open Buddy's browser for ${site.name}.`);
    } finally {
      setBusy((prev) => ({ ...prev, [site.id]: null }));
    }
  }, []);

  const byGroup = {};
  for (const site of sites) {
    (byGroup[site.group] || (byGroup[site.group] = [])).push(site);
  }
  const groupOrder = ["marketplace", "social", "ai", "infrastructure", "other"];

  return (
    <div className="app-shell">
      <ReconnectBanner />
      <header className="topbar">
        <div>
          <p className="eyebrow">Boss Listers</p>
          <h1>Sign in once — every site</h1>
        </div>
        <nav>
          <Link className="nav-link" href="/">Stager</Link>
          <Link className="nav-link" href="/connected-accounts">Connected accounts</Link>
          <Link className="nav-link" href="/setup-guide">Setup guide</Link>
        </nav>
      </header>

      <p className="panel-sub">
        One site list shared with Shelfline (config/sites.json). Sign in opens
        the Buddy browser at the site login page; you sign in yourself. Buddy
        never types or sees your password. Status is checked against each site
        sign-in indicator, never stored as a credential.
      </p>

      {error && <p role="alert" style={{ color: "#dc2626" }}>{error}</p>}
      {notice && <p role="status" style={{ color: "#166534" }}>{notice}</p>}

      <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 16, flexWrap: "wrap" }}>
        <button type="button" onClick={checkAll} disabled={loading} style={{ marginRight: 8 }}>
          {loading ? "Checking all…" : "Check all"}
        </button>
        <button type="button" onClick={handleSignoutEverywhere} disabled={loading || busy.everywhere} style={{ marginRight: 8, background: "#dc2626" }}>
          {busy.everywhere ? "Signing out…" : "Sign out everywhere"}
        </button>
        <span style={{ fontSize: 12, color: "#6b7280" }}>
          Sites checked one at a time with a short pause between — never all at once.
        </span>
      </div>

      <div className="platform-grid">
        {groupOrder.map((group) => {
          const groupSites = byGroup[group] || [];
          if (groupSites.length === 0) return null;
          return (
            <section key={group} style={{ marginBottom: 24 }}>
              <h2 style={{ fontSize: 14, color: "#6b7280", textTransform: "uppercase", letterSpacing: "0.05em", margin: "0 0 8px 0" }}>{groupLabel(group)}</h2>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", gap: 12 }}>
                {groupSites.map((site) => {
                  const isBusy = Boolean(busy[site.id]);
                  const signedOut = site.status === "signed_out";
                  return (
                    <div key={site.id} className="panel" style={{ padding: 14, border: signedOut ? "1px solid #d97706" : undefined }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 6 }}>
                        <strong>{site.name}</strong>
                        {statusPill(site.status)}
                      </div>
                      <p style={{ fontSize: 13, color: "#4b5563", minHeight: 44, margin: "0 0 10px 0" }}>
                        {site.notes || "No notes."}
                      </p>
                      {site.lastChecked && (
                        <p style={{ fontSize: 11, color: "#9ca3af", margin: "0 0 10px 0" }}>
                          Last checked: {new Date(site.lastChecked).toLocaleString()}
                        </p>
                      )}
                      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                        <button
                          type="button"
                          disabled={isBusy || site.loginUrl === "check" || site.status === "signed_in"}
                          onClick={() => handleSignIn(site)}
                          title={site.loginUrl === "check" ? "Sign-in URL not confirmed yet." : undefined}
                        >
                          {isBusy ? (site.status === "signed_in" ? "Opening…" : "Opening…") : site.status === "signed_in" ? "Signed in" : "Sign in"}
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => checkOne(site)}
                          style={{ fontSize: 12 }}
                        >
                          {isBusy ? "Checking…" : "Re-check"}
                        </button>
                        {signedOut && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleSignIn(site)}
                            style={{ fontSize: 12, background: "#d97706" }}
                          >
                            Sign in again
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
