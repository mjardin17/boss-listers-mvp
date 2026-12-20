import { useCallback, useEffect, useState } from "react";
import { authedFetch } from "../lib/clientAuth";

const COLORS = { bg: "#101827", panel: "#172334", edge: "#354052", ink: "#f4f0e8", muted: "#acb9ca", green: "#55b894", amber: "#e5bd59", red: "#ed8b80" };

export default function AiSettings() {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    setBusy(true); setError("");
    try {
      const response = await authedFetch("/api/buddy/browser/status");
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error(result.error || "Could not read model status.");
      setData(result);
    } catch (e) { setError(e.message || "Could not read model status."); }
    finally { setBusy(false); }
  }, []);
  useEffect(() => { load(); }, [load]);
  const tone = (ok) => ok ? COLORS.green : COLORS.red;
  return <main style={{ minHeight: "100vh", padding: 22, background: COLORS.bg, color: COLORS.ink, fontFamily: "system-ui", maxWidth: 860, margin: "auto" }}>
    <a href="/buddy-live" style={{ color: COLORS.amber }}>← Buddy Live</a>
    <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "center", marginTop: 12 }}><div><h1 style={{ marginBottom: 4 }}>Buddy AI settings</h1><p style={{ color: COLORS.muted, marginTop: 0 }}>Buddy's browser uses free models only: Ollama first, then the configured free cloud fallbacks.</p></div><button onClick={load} disabled={busy} style={{ padding: "9px 13px" }}>{busy ? "Checking…" : "Refresh"}</button></div>
    {error && <p role="alert" style={{ color: COLORS.red }}>{error}</p>}
    {data && <>
      <section style={{ padding: 14, background: COLORS.panel, border: `1px solid ${COLORS.edge}`, borderRadius: 10, marginTop: 14 }}><h2 style={{ marginTop: 0 }}>Ollama · {data.ollama.reachable ? "Running" : "Not running"}</h2><p style={{ color: COLORS.muted }}>Address: {data.ollama.baseUrl}</p><p>Thinking model: <b>{data.ollama.thinkingModel || "Not found"}</b> · screenshot vision: <b>{data.ollama.visionModel || "Not found"}</b></p><div style={{ display: "grid", gap: 7 }}>{data.models.map((model) => <div key={model.id} style={{ display: "flex", justifyContent: "space-between", gap: 12, padding: 9, borderRadius: 7, background: "#101827" }}><span><b>{model.id}</b><small style={{ display: "block", color: COLORS.muted }}>{model.job}</small></span><span style={{ color: tone(model.available) }}>{model.available ? "Installed · reachable" : !data.ollama.reachable ? "Ollama offline · status unknown" : "Not installed"}</span></div>)}</div>{data.otherInstalled?.length > 0 && <p style={{ color: COLORS.muted }}>Other Ollama models: {data.otherInstalled.join(", ")}</p>}</section>
      <section style={{ padding: 14, background: COLORS.panel, border: `1px solid ${COLORS.edge}`, borderRadius: 10, marginTop: 14 }}><h2 style={{ marginTop: 0 }}>Free cloud fallbacks</h2>{data.cloudFallbacks.map((provider) => <p key={provider.provider} style={{ color: tone(provider.ready) }}>{provider.label}: {provider.ready ? "Ready (key present)" : "Not configured"}</p>)}<p style={{ color: COLORS.amber }}>OpenRouter is restricted to free models. Paid providers: blocked.</p></section>
    </>}
  </main>;
}
