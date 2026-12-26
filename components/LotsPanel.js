"use client";

// components/LotsPanel.js
// Private lot drafts on /command: list them, preview one as a Facebook-style card.
// The preview is a dry run through the real eBay group-listing path — nothing is
// posted, listed or synced. Listing needs Buddy's confirm card, your Approve and
// PUBLISH_LIVE. There is no post button here on purpose.

import { useEffect, useState } from "react";
import { authedFetch } from "../lib/clientAuth";
import LotPreviewCard from "./LotPreviewCard";

const field = { background: "#1b2330", border: "1px solid #2a3444", borderRadius: 8, color: "#eef2f7", padding: "8px 10px", fontSize: 14, width: "100%" };
const label = { fontSize: 12, color: "#98a6b8", display: "block", margin: "8px 0 4px" };

async function apiJson(url, options) {
  const response = await authedFetch(url, options);
  const json = await response.json().catch(() => ({}));
  if (!response.ok || json.ok === false) throw new Error(json.error || "That request did not work.");
  return json;
}

function LotRow({ lot, onPreview, busy, preview }) {
  const [description, setDescription] = useState("");
  const [condition, setCondition] = useState("");
  const [categoryId, setCategoryId] = useState("");
  return (
    <div style={{ borderTop: "1px solid #232c3a", padding: "12px 0" }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
        <div style={{ fontSize: 14 }}>
          <div style={{ fontWeight: 600 }}>{lot.title}</div>
          <div style={{ color: "#98a6b8", marginTop: 2 }}>${Number(lot.price).toFixed(2)} · {lot.memberSkus.length} members ({lot.memberSkus.join(", ")})</div>
        </div>
        <button type="button" disabled={busy} onClick={() => onPreview(lot, { description, condition, categoryId })} style={{ background: busy ? "#2a3444" : "#f2b632", color: "#0c121c", border: 0, borderRadius: 8, padding: "10px 14px", fontWeight: 700, cursor: busy ? "default" : "pointer", minHeight: 44 }}>
          {busy ? "Previewing…" : "Preview (dry run)"}
        </button>
      </div>
      <label style={label} htmlFor={`lot-desc-${lot.id}`}>Description (leave blank to draft one from the real member titles)</label>
      <input id={`lot-desc-${lot.id}`} style={field} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Draft from member titles…" />
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
        <div>
          <label style={label} htmlFor={`lot-cond-${lot.id}`}>Condition (blank = use it if all members agree)</label>
          <input id={`lot-cond-${lot.id}`} style={field} value={condition} onChange={(e) => setCondition(e.target.value)} placeholder="used" />
        </div>
        <div>
          <label style={label} htmlFor={`lot-cat-${lot.id}`}>eBay category id (needed for live)</label>
          <input id={`lot-cat-${lot.id}`} style={field} value={categoryId} onChange={(e) => setCategoryId(e.target.value)} placeholder="e.g. 183048" inputMode="numeric" />
        </div>
      </div>
      {preview?.error ? <p style={{ color: "#e8917f", fontSize: 13, margin: "10px 0 0" }}>{preview.error}{Array.isArray(preview.errors) && preview.errors.length > 1 ? ` (${preview.errors.join("; ")})` : ""}</p> : null}
      {preview?.data ? <div style={{ marginTop: 12 }}><LotPreviewCard preview={preview.data} /></div> : null}
    </div>
  );
}

export default function LotsPanel() {
  const [lots, setLots] = useState(null);
  const [failed, setFailed] = useState(false);
  const [busyId, setBusyId] = useState(null);
  const [previews, setPreviews] = useState({});

  useEffect(() => {
    apiJson("/api/lots").then((j) => setLots(j.lots || [])).catch(() => setFailed(true));
  }, []);

  async function previewLot(lot, inputs) {
    setBusyId(lot.id);
    setPreviews((prev) => ({ ...prev, [lot.id]: null }));
    try {
      const data = await apiJson("/api/lots/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lotId: lot.id, description: inputs.description || undefined, condition: inputs.condition || undefined, categoryId: inputs.categoryId || undefined }),
      });
      setPreviews((prev) => ({ ...prev, [lot.id]: { data } }));
    } catch (error) {
      setPreviews((prev) => ({ ...prev, [lot.id]: { error: error.message } }));
    } finally {
      setBusyId(null);
    }
  }

  if (failed) return <p style={{ color: "#8e9db3", margin: 0, fontSize: 14 }}>Not available</p>;
  if (!lots) return <p style={{ color: "#8e9db3", margin: 0, fontSize: 14 }}>Loading…</p>;
  if (!lots.length) return <p style={{ color: "#8e9db3", margin: 0, fontSize: 14 }}>No lot drafts yet. Ask Buddy to make a lot (for example: “make a lot of SKU1 and SKU2 for $40, here’s the group photo”). Lots are only made when you ask.</p>;
  return (
    <div>
      {lots.map((lot) => (
        <LotRow key={lot.id} lot={lot} busy={busyId === lot.id} onPreview={previewLot} preview={previews[lot.id]} />
      ))}
    </div>
  );
}
