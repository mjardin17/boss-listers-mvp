"use client";

// components/BatchIntake.js
// Buddy Lounge on the Boss List page: drop in a pile of photos, say how many
// belong to each item, and the free buddies walk every item through the bosses
// (Identify, Listing, Price, Draft). Josh approves at the end. Nothing goes live
// until he also presses OK on the listing page.

import { useEffect, useRef, useState } from "react";
import imageCompression from "browser-image-compression";
import { authedFetch } from "../lib/clientAuth";
import { EBAY_PHOTO_LIMIT, planPhotoGroups, repeatedTitleHints } from "../lib/intake/batchPlan";

const INK = "#f1e9d6";
const MUTED = "#8e9db3";
const PANEL = "#151e2d";
const RAISED = "#1f2a3b";
const AMBER = "#e0a84a";
const GREEN = "#6fbf8e";
const RED = "#e8917f";
const STATUS = {
  queued: ["Waiting", MUTED], working: ["Working", AMBER], needs_ok: ["Needs your OK", AMBER],
  stuck: ["Stuck", RED], approved: ["Approved", GREEN], rejected: ["Rejected", MUTED],
};
const STAGES = ["identify", "listing", "price", "draft", "review"];
const PHOTO_CHOICES = Array.from({ length: EBAY_PHOTO_LIMIT }, (_, i) => i + 1);
const CONDITIONS = ["new", "like-new", "used", "for-parts", "refurbished"];
const MODES = [
  ["listing", "List them"],
  ["inventory", "Inventory only"],
  ["pokemon", "Pokémon cards"],
];
const DISPOSITIONS = [
  ["draft", "Save as draft"],
  ["inventory", "Save to inventory"],
  ["live", "Go live (needs your OK)"],
];
const SHAPES = [
  ["single", "One listing"],
  ["multi", "One listing, several items"],
  ["variation", "Variation listing"],
];

function toBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Could not read a photo"));
    reader.readAsDataURL(file);
  });
}

async function uploadPhoto(file) {
  const small = await imageCompression(file, { maxSizeMB: 1.5, maxWidthOrHeight: 1600, useWebWorker: true }).catch(() => file);
  const imageBase64 = await toBase64(small);
  const res = await authedFetch("/api/uploads/image", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ imageBase64, imageMediaType: small.type || "image/jpeg", imageFilename: file.name }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) throw new Error(data.error || "Photo upload failed");
  return data.url;
}

function money(amount, currency) {
  if (amount == null) return "No price";
  const symbol = currency === "EUR" ? "€" : "$";
  return `${symbol}${amount}`;
}

function kindLabel(kind) {
  if (kind === "sold") return "sold";
  if (kind === "asking") return "asking";
  if (kind === "estimate") return "market guide";
  return "unavailable";
}

function GradeLadder({ ladder }) {
  if (!ladder || !Array.isArray(ladder.grades)) return null;
  return (
    <div style={{ marginTop: 8, fontSize: 12 }}>
      {ladder.grades.map((grade) => (
        <div key={grade.id} style={{ marginTop: 6 }}>
          <strong>{grade.label}</strong>
          {(grade.quotes || []).map((row, index) => (
            <div key={`${grade.id}-${row.source}-${index}`} style={{ color: MUTED, marginTop: 2 }}>
              {money(row.amount, row.currency)} · {row.source} · {kindLabel(row.kind)}
              {row.note ? ` — ${row.note}` : ""}
            </div>
          ))}
        </div>
      ))}
      {(ladder.notes || []).map((note) => <p key={note} style={{ color: MUTED, margin: "6px 0 0" }}>{note}</p>)}
      {ladder.catalog?.rarity ? <p style={{ color: MUTED, margin: "6px 0 0" }}>Catalog rarity from the Pokémon TCG API: {ladder.catalog.rarity}</p> : null}
    </div>
  );
}

function fieldStyle() {
  return { width: "100%", boxSizing: "border-box", background: PANEL, color: INK, border: 0, borderRadius: 6, padding: "6px 8px", font: "inherit" };
}

export default function BatchIntake() {
  const [items, setItems] = useState([]);
  const [perItem, setPerItem] = useState(6);
  const [mode, setMode] = useState("listing");
  const [disposition, setDisposition] = useState("draft");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [editing, setEditing] = useState(null);
  const [variationHref, setVariationHref] = useState("");
  const fileRef = useRef(null);

  async function load() {
    const res = await authedFetch("/api/intake").catch(() => null);
    const data = res ? await res.json().catch(() => ({})) : {};
    if (data.ok) setItems(data.items);
  }
  useEffect(() => { load(); }, []);

  async function run() {
    setBusy("The buddies are working...");
    const res = await authedFetch("/api/intake/run", { method: "POST" }).catch(() => null);
    const data = res ? await res.json().catch(() => ({})) : {};
    if (data.ok) setItems(data.items); else setError(data.error || "The buddies could not run.");
    setBusy("");
  }

  async function onPick(event) {
    const files = [...(event.target.files || [])].filter((f) => f.type.startsWith("image/"));
    event.target.value = "";
    if (!files.length) return;
    setError("");
    const plan = planPhotoGroups(files.length, perItem);
    setNote(plan.warning);
    const groups = [];
    for (let i = 0; i < files.length; i += plan.perItem) groups.push(files.slice(i, i + plan.perItem));
    const batchId = typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `batch-${Date.now()}`;
    const chosenDisposition = mode === "inventory" ? "inventory" : disposition;
    try {
      for (let g = 0; g < groups.length; g += 1) {
        setBusy(`Uploading item ${g + 1} of ${groups.length}...`);
        const urls = [];
        for (const file of groups[g]) urls.push(await uploadPhoto(file));
        const res = await authedFetch("/api/intake", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ photos: urls, mode, disposition: chosenDisposition, batchId }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ok) throw new Error(data.error || "Could not add the item");
      }
      await load();
      await run();
    } catch (err) {
      setError(err.message || "Upload failed");
      setBusy("");
      load();
    }
  }

  async function post(body) {
    const res = await authedFetch("/api/intake/decide", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!data.ok) {
      setError(data.error || "Could not save that");
      return null;
    }
    return data;
  }

  async function decide(id, action) {
    const data = await post({ id, action });
    if (!data) return;
    await load();
    if (action !== "reject" && action !== "edit") await run();
  }

  async function saveEdit(event) {
    event.preventDefault();
    if (!editing) return;
    const data = await post({ id: editing.id, action: "edit", fields: editing.fields });
    if (!data) return;
    setEditing(null);
    await load();
  }

  async function makeVariation() {
    const newestBatch = items.find((item) => item.batchId && item.status !== "rejected")?.batchId;
    const ids = items.filter((item) => item.status !== "rejected" && item.draft?.title && (!newestBatch || item.batchId === newestBatch)).map((item) => item.id);
    setError("");
    setBusy("Saving the variation draft...");
    const res = await authedFetch("/api/intake/variation", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids }),
    });
    const data = await res.json().catch(() => ({}));
    setBusy("");
    if (!res.ok || !data.ok) {
      setError(data.error || "Could not make the variation listing.");
      return;
    }
    setVariationHref(data.href);
  }

  const waiting = items.filter((i) => i.status === "queued").length;
  const named = items.filter((item) => item.status !== "rejected" && item.draft?.title);
  const hints = repeatedTitleHints(items);

  return (
    <section style={{ background: PANEL, border: `1px solid ${RAISED}`, borderRadius: 14, padding: 16, marginBottom: 18, color: INK }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center", justifyContent: "space-between" }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 18 }}>Buddy Lounge: add a pile of items</h2>
          <p style={{ margin: "4px 0 0", color: MUTED, fontSize: 13 }}>Photos of items from around the house. The free buddies identify, write, price and draft each one. You approve. Nothing goes live until you also press OK on the listing page.</p>
        </div>
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <label style={{ fontSize: 13, color: MUTED }}>Mode{" "}
            <select value={mode} onChange={(e) => setMode(e.target.value)} style={{ background: RAISED, color: INK, border: 0, borderRadius: 6, padding: "6px 8px" }}>
              {MODES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          {mode !== "inventory" && (
            <label style={{ fontSize: 13, color: MUTED }}>After the scan{" "}
              <select value={disposition} onChange={(e) => setDisposition(e.target.value)} style={{ background: RAISED, color: INK, border: 0, borderRadius: 6, padding: "6px 8px" }}>
                {DISPOSITIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
          )}
          <label style={{ fontSize: 13, color: MUTED }}>Photos per item{" "}
            <select value={perItem} onChange={(e) => setPerItem(Number(e.target.value))} style={{ background: RAISED, color: INK, border: 0, borderRadius: 6, padding: "6px 8px" }}>
              {PHOTO_CHOICES.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={onPick} />
          <button type="button" disabled={Boolean(busy)} onClick={() => fileRef.current?.click()} style={{ background: AMBER, color: "#1a1206", border: 0, borderRadius: 8, padding: "9px 14px", fontWeight: 600, cursor: "pointer" }}>Choose photos</button>
          {waiting > 0 && !busy && <button type="button" onClick={run} style={{ background: RAISED, color: INK, border: 0, borderRadius: 8, padding: "9px 14px", cursor: "pointer" }}>Run {waiting} waiting</button>}
        </div>
      </div>
      <p style={{ color: MUTED, fontSize: 12, margin: "8px 0 0" }}>
        {mode === "inventory" && "Inventory only: each scan is saved into your stock so you can pick what to post later. It is not listed."}
        {mode === "pokemon" && "Pokémon cards: the scan reads the name, set, number, rarity, holo, and condition, then shows PSA 10, PSA 9, PSA 8, and raw prices from each source that actually has one."}
        {mode === "listing" && "List them: the buddies write a draft. Up to 24 photos per item, which is eBay's photo limit."}
        {" "}
        <a href="/channels/create-listing" style={{ color: AMBER }}>Open the variation builder</a>
      </p>
      {busy && <p style={{ color: AMBER, fontSize: 13, margin: "10px 0 0" }}>{busy}</p>}
      {note && <p style={{ color: AMBER, fontSize: 13, margin: "10px 0 0" }}>{note}</p>}
      {error && <p style={{ color: RED, fontSize: 13, margin: "10px 0 0" }}>{error}</p>}
      {named.length >= 2 && (
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginTop: 10 }}>
          <button type="button" disabled={Boolean(busy)} onClick={makeVariation} style={{ background: RAISED, color: INK, border: 0, borderRadius: 8, padding: "8px 12px", cursor: "pointer" }}>Make one variation listing from these items</button>
          {variationHref && <a href={variationHref} style={{ color: AMBER, fontSize: 13 }}>Open it in the variation builder</a>}
        </div>
      )}
      {items.length > 0 && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))", gap: 12, marginTop: 14 }}>
          {items.slice(0, 60).map((item) => {
            const [label, color] = STATUS[item.status] || ["", MUTED];
            const step = Math.max(STAGES.indexOf(item.stage), 0);
            const last = item.log[item.log.length - 1];
            const card = item.card;
            const sameName = hints.find((hint) => hint.id === item.id);
            const conditions = CONDITIONS.includes(item.draft?.condition) || !item.draft?.condition ? CONDITIONS : [item.draft.condition, ...CONDITIONS];
            return (
              <article key={item.id} style={{ background: RAISED, borderRadius: 12, padding: 12 }}>
                <div style={{ display: "flex", gap: 10 }}>
                  <img src={item.photos[0]} alt="" width={64} height={64} style={{ objectFit: "cover", borderRadius: 8, flex: "none" }} />
                  <div style={{ minWidth: 0 }}>
                    <strong style={{ fontSize: 14, display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{item.draft.title || "Looking at the photos..."}</strong>
                    <span style={{ color, fontSize: 12 }}>● {label}</span>
                    <span style={{ color: MUTED, fontSize: 12 }}> · {item.photos.length} photos · step {Math.min(step + 1, 5)} of 5</span>
                  </div>
                </div>
                {card && (
                  <p style={{ margin: "8px 0 0", fontSize: 12, color: MUTED }}>
                    {[card.name, card.set, card.cardNumber ? `#${card.cardNumber}` : null, card.rarity, card.holo === true ? "Holo" : card.holo === false ? "Not holo" : null, card.condition].filter(Boolean).join(" · ")}
                  </p>
                )}
                {item.groupPrice?.repeated === false && Array.isArray(item.groupPrice.pieces) && item.groupPrice.pieces.map((piece) => (
                  <p key={`${piece.name}-${piece.count}`} style={{ margin: "8px 0 0", fontSize: 13 }}>
                    {piece.name}{piece.count > 1 ? ` × ${piece.count}` : ""}: {piece.amount != null ? `$${piece.line}` : "No price"}{" "}
                    <span style={{ color: MUTED }}>{piece.note}</span>
                  </p>
                ))}
                {item.price && item.groupPrice?.repeated !== false && (
                  <p style={{ margin: "8px 0 0", fontSize: 13 }}>
                    {item.quantity > 1 ? "One item: " : ""}
                    {item.price.suggested != null ? `$${item.price.suggested}` : "No single price"}{" "}
                    <span style={{ color: MUTED }}>{item.price.note}</span>
                  </p>
                )}
                {item.groupPrice && item.quantity > 1 && (
                  <p style={{ margin: "4px 0 0", fontSize: 13 }}>
                    {item.groupPrice.basis === "partial" ? "Partial total" : `All ${item.groupPrice.count}`}: {item.groupPrice.suggested != null ? `$${item.groupPrice.suggested}` : "not calculated"}{" "}
                    <span style={{ color: MUTED }}>{item.groupPrice.note}</span>
                  </p>
                )}
                <GradeLadder ladder={item.gradeLadder} />
                {item.listingShape && (
                  <label style={{ display: "block", marginTop: 8, fontSize: 12, color: MUTED }}>
                    Listing{" "}
                    <select value={item.listingShape} onChange={(e) => post({ id: item.id, action: "shape", listingShape: e.target.value }).then(() => load())} style={{ background: PANEL, color: INK, border: 0, borderRadius: 6, padding: "4px 6px" }}>
                      {SHAPES.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
                    </select>
                    <span style={{ display: "block", marginTop: 4 }}>{item.listingShapeReason}</span>
                  </label>
                )}
                {item.mode !== "inventory" && (
                  <label style={{ display: "block", marginTop: 8, fontSize: 12, color: MUTED }}>
                    Save as{" "}
                    <select value={item.disposition || "draft"} onChange={(e) => post({ id: item.id, action: "disposition", disposition: e.target.value }).then(() => load())} style={{ background: PANEL, color: INK, border: 0, borderRadius: 6, padding: "4px 6px" }}>
                      {DISPOSITIONS.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
                    </select>
                  </label>
                )}
                {sameName && <p style={{ margin: "8px 0 0", fontSize: 12, color: AMBER }}>This and the next item were both named “{sameName.title}”. If they are one item, raise photos per item next time.</p>}
                {item.error && <p style={{ margin: "8px 0 0", fontSize: 12, color: RED }}>{item.error}</p>}
                {last && <p style={{ margin: "8px 0 0", fontSize: 12, color: MUTED }}>{last.boss}: {last.text}</p>}
                {item.status === "approved" && item.disposition === "live" && item.sku && (
                  <p style={{ margin: "8px 0 0", fontSize: 12 }}><a href={`/channels/create-listing?sku=${encodeURIComponent(item.sku)}`} style={{ color: AMBER }}>Approved. Open the listing and press OK to post it. Nothing is live yet.</a></p>
                )}
                {item.listingShape === "variation" && variationHref && (
                  <p style={{ margin: "8px 0 0", fontSize: 12 }}><a href={variationHref} style={{ color: AMBER }}>Open this pile in the variation builder</a></p>
                )}
                {editing?.id === item.id ? (
                  <form onSubmit={saveEdit} style={{ display: "grid", gap: 6, marginTop: 10 }}>
                    <input aria-label="Title" value={editing.fields.title} onChange={(e) => setEditing({ ...editing, fields: { ...editing.fields, title: e.target.value } })} style={fieldStyle()} />
                    <textarea aria-label="Description" value={editing.fields.description} onChange={(e) => setEditing({ ...editing, fields: { ...editing.fields, description: e.target.value } })} rows={3} style={fieldStyle()} />
                    <input aria-label="Price" type="number" min="0" step="0.01" value={editing.fields.price} onChange={(e) => setEditing({ ...editing, fields: { ...editing.fields, price: e.target.value } })} style={fieldStyle()} />
                    <select aria-label="Condition" value={editing.fields.condition} onChange={(e) => setEditing({ ...editing, fields: { ...editing.fields, condition: e.target.value } })} style={fieldStyle()}>
                      {conditions.map((value) => <option key={value} value={value}>{value}</option>)}
                    </select>
                    <input aria-label="Brand" value={editing.fields.brand} onChange={(e) => setEditing({ ...editing, fields: { ...editing.fields, brand: e.target.value } })} placeholder="Brand" style={fieldStyle()} />
                    <input aria-label="Category" value={editing.fields.category} onChange={(e) => setEditing({ ...editing, fields: { ...editing.fields, category: e.target.value } })} placeholder="Category" style={fieldStyle()} />
                    <input aria-label="Quantity" type="number" min="1" step="1" value={editing.fields.quantity} onChange={(e) => setEditing({ ...editing, fields: { ...editing.fields, quantity: e.target.value } })} style={fieldStyle()} />
                    <div style={{ display: "flex", gap: 8 }}>
                      <button type="submit" style={{ background: GREEN, color: "#0d1a12", border: 0, borderRadius: 6, padding: "6px 10px", cursor: "pointer", fontWeight: 600 }}>Save edits</button>
                      <button type="button" onClick={() => setEditing(null)} style={{ background: "transparent", color: MUTED, border: `1px solid ${MUTED}`, borderRadius: 6, padding: "6px 10px", cursor: "pointer" }}>Cancel</button>
                    </div>
                  </form>
                ) : (
                  <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
                    {item.status === "needs_ok" && <button type="button" onClick={() => decide(item.id, "approve")} style={{ background: GREEN, color: "#0d1a12", border: 0, borderRadius: 6, padding: "6px 10px", cursor: "pointer", fontWeight: 600 }}>{item.stage === "review" ? "Approve" : "Looks right, keep going"}</button>}
                    {item.status === "stuck" && <button type="button" onClick={() => decide(item.id, "retry")} style={{ background: AMBER, color: "#1a1206", border: 0, borderRadius: 6, padding: "6px 10px", cursor: "pointer" }}>Try again</button>}
                    {["needs_ok", "stuck", "approved"].includes(item.status) && item.draft?.title && (
                      <button type="button" onClick={() => setEditing({ id: item.id, fields: { title: item.draft.title || "", description: item.draft.description || "", price: item.price?.suggested ?? "", condition: item.draft.condition || "used", brand: item.draft.brand || "", category: item.draft.category || "", quantity: item.quantity || 1 } })} style={{ background: AMBER, color: "#1a1206", border: 0, borderRadius: 6, padding: "6px 10px", cursor: "pointer", fontWeight: 600 }}>Edit</button>
                    )}
                    {["needs_ok", "stuck"].includes(item.status) && <button type="button" onClick={() => decide(item.id, "reject")} style={{ background: "transparent", color: MUTED, border: `1px solid ${MUTED}`, borderRadius: 6, padding: "6px 10px", cursor: "pointer" }}>Reject</button>}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
