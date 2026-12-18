import { useEffect, useState } from "react";

export default function StoreSignupPage() {
  const [source, setSource] = useState({});
  const [email, setEmail] = useState("");
  const [categories, setCategories] = useState("");
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setSource({ site: params.get("site") || "", card: params.get("card") || "", code: params.get("code") || "", social: params.get("social") || "" });
  }, []);
  async function submit(event) {
    event.preventDefault(); setBusy(true); setMessage(""); setError("");
    try {
      const response = await fetch("/api/store-return/signup", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, consent, ...source, favoriteCategories: categories.split(",").map((x) => x.trim()).filter(Boolean).slice(0, 12) }) });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || "Signup could not be started.");
      setMessage(data.alreadyConfirmed ? "This email is already confirmed." : "Check your inbox and confirm your address. You are not subscribed until you click the confirmation link.");
      setEmail(""); setConsent(false);
    } catch (err) { setError(err.message || "Please try again later."); }
    finally { setBusy(false); }
  }
  return <main style={{ maxWidth: 560, margin: "48px auto", padding: 24, fontFamily: "Arial,sans-serif", color: "#17231b" }}>
    <h1>Jardins Outpost updates</h1>
    <p>Get Drop of the Day and new arrivals in categories you choose. We only send marketing email after you confirm your address. Every email includes an unsubscribe link.</p>
    <form onSubmit={submit} style={{ display: "grid", gap: 14 }}>
      <label>Email address<input required type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} style={{ display: "block", width: "100%", padding: 10, marginTop: 5 }} /></label>
      <label>Favorite categories (optional, comma separated)<input value={categories} onChange={(e) => setCategories(e.target.value)} maxLength={500} style={{ display: "block", width: "100%", padding: 10, marginTop: 5 }} /></label>
      <label style={{ display: "flex", gap: 10, alignItems: "flex-start" }}><input required type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} /><span>Yes, email me Jardins Outpost new arrivals and occasional buyer offers. I can unsubscribe at any time.</span></label>
      {error && <p role="alert" style={{ color: "#b91c1c" }}>{error}</p>}{message && <p role="status">{message}</p>}
      <button type="submit" disabled={busy || !consent} style={{ padding: 12, fontWeight: 700 }}>{busy ? "Sending confirmation…" : "Email me a confirmation link"}</button>
    </form>
  </main>;
}
