"use client";

// components/BatchIntake.js
// Buddy Lounge on the Boss List page: drop in a pile of photos, say how many
// belong to each item, and the free buddies walk every item through the bosses
// (Identify, Listing, Price, Draft). Josh approves at the end. Nothing goes live.

import { useEffect, useRef, useState } from "react";
import imageCompression from "browser-image-compression";
import { authedFetch } from "../lib/clientAuth";
import EbayDraftPreview, { ListedOnEbay } from "./EbayDraftPreview";
import BackgroundRemovalTool from "./BackgroundRemovalTool";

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

export default function BatchIntake() {
  const [items, setItems] = useState([]);
  const [perItem, setPerItem] = useState(6);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [picked, setPicked] = useState([]);
  const [open, setOpen] = useState(null);
  const [matches, setMatches] = useState(null);
  const [preview, setPreview] = useState(null);
  const [editingPhoto, setEditingPhoto] = useState(null);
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
    const picked = [...(event.target.files || [])];
    const isPhoto = (f) => f.type.startsWith("image/") || /\.(jpe?g|png|webp|gif|avif|heic|heif)$/i.test(f.name || "");
    const files = picked.filter(isPhoto);
    const skipped = picked.filter((f) => !isPhoto(f));
    event.target.value = "";
    if (!files.length) {
      if (picked.length) setError(`None of the ${picked.length} files you picked look like photos, so nothing was added.`);
      return;
    }
    setError(skipped.length ? `Skipped ${skipped.length} file${skipped.length === 1 ? "" : "s"} that did not look like photos: ${skipped.slice(0, 3).map((f) => f.name).join(", ")}${skipped.length > 3 ? "..." : ""}` : "");
    const groups = [];
    for (let i = 0; i < files.length; i += perItem) groups.push(files.slice(i, i + perItem));
    try {
      for (let g = 0; g < groups.length; g += 1) {
        setBusy(`Uploading item ${g + 1} of ${groups.length}...`);
        const urls = [];
        for (const file of groups[g]) urls.push(await uploadPhoto(file));
        const res = await authedFetch("/api/intake", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ photos: urls }) });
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

  async function decide(id, action) {
    const res = await authedFetch("/api/intake/decide", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, action }) });
    const data = await res.json().catch(() => ({}));
    if (!data.ok) return setError(data.error || "Could not save that");
    await load();
    if (action !== "reject") await run();
  }

  const toggle = (id) => setPicked((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));

  async function combine() {
    setError(""); setNotice("");
    const res = await authedFetch("/api/intake/combine", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: picked }) }).catch(() => null);
    const data = res ? await res.json().catch(() => ({})) : {};
    if (data.ok) { setNotice(`${data.draft.itemCount} drafts are now one variation listing. Review it on the Stock page.`); setPicked([]); }
    else setError(data.error || "Could not combine those.");
  }

  async function openDraft(item) {
    setOpen(item); setMatches(null); setPreview(null); setEditingPhoto(null);
    const res = await authedFetch(`/api/intake/matches?id=${encodeURIComponent(item.id)}`).catch(() => null);
    const data = res ? await res.json().catch(() => ({})) : {};
    setMatches(data.ok ? data.matches : []);
  }

  async function loadPreview(id) {
    setPreview({ id });
    const res = await authedFetch(`/api/intake/ebay-preview?id=${encodeURIComponent(id)}`).catch(() => null);
    const data = res ? await res.json().catch(() => ({})) : {};
    const next = data.ok ? { id, data: data.preview } : { id, error: data.error || "Could not load the eBay preview. Try again." };
    setPreview((cur) => (cur?.id === id ? next : cur)); // another draft may be open by now
  }

  async function sendJson(url, body) {
    const res = await authedFetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
    return (res && await res.json().catch(() => null)) || { ok: false };
  }

  async function saveShipping(id, policyId) {
    const data = await sendJson("/api/intake/ebay-shipping", { policyId });
    if (!data.ok) return data.error || "Could not save your shipping choice. Try again.";
    await loadPreview(id);
    return "";
  }

  // Resolves to a message when it did not post, or "" when it is live.
  async function postToEbay(id, check) {
    const data = await sendJson("/api/intake/ebay-post", { id, check });
    if (!data.ok) {
      if (data.preview) setPreview((cur) => (cur?.id === id ? { id, data: data.preview } : cur));
      return data.error || "No answer came back. Tap Post to eBay again: it checks eBay first and won't list it twice.";
    }
    setOpen((cur) => (cur?.id === id ? data.item : cur));
    await load();
    return "";
  }

  // The draft is already live, so this only ties its stock item to the listing. Nothing is posted.
  async function addToStock(id) {
    const data = await sendJson("/api/intake/ebay-post", { id });
    if (!data.ok) return data.error || "No answer came back. Try again.";
    setOpen((cur) => (cur?.id === id ? data.item : cur));
    await load();
    return "";
  }

  async function startFrom(m) {
    const res = await authedFetch("/api/intake/matches", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: open.id, itemId: m.itemId, match: m }) }).catch(() => null);
    const data = res ? await res.json().catch(() => ({})) : {};
    if (data.ok) { setOpen(data.item); setNotice(`Draft now starts from that listing: title, category, condition and ${data.copied} item details copied. Your photos stay.`); if (preview) loadPreview(data.item.id); await load(); }
    else setError(data.error || "Could not start from that one.");
  }

  // Photo Studio Step 4: save a studio result back over one draft photo.
  async function saveEditedDraftPhoto(index, studioResult) {
    const file = studioResult?.editedFile || studioResult?.backgroundFile || studioResult?.cutoutFile || studioResult?.whiteSquareFile;
    if (!file || !open) return;
    const url = await uploadPhoto(file);
    const res = await authedFetch("/api/intake", {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: open.id, photoIndex: index, photoUrl: url }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || "Could not save the edited photo to this draft.");
    setOpen(data.item);
    setNotice("Photo updated in this draft. Your original uploads are untouched.");
    setEditingPhoto(null);
    if (preview?.id === open.id) await loadPreview(open.id); // Step 5: eBay preview shows the edited photo
    await load();
  }

  // "Apply this background to all photos in this draft": every kept draft
  // photo goes through the same free local cutout + background route.
  async function applyBackgroundToAllDraft(backgroundId) {
    if (!open) return;
    let current = open;
    for (let n = 0; n < current.photos.length; n += 1) {
      const blob = await (await fetch(current.photos[n])).blob();
      const full = await toBase64(blob);
      const imageBase64 = String(full).split(",")[1] || "";
      const res = await authedFetch("/api/omni-lister/remove-bg", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ imageBase64, imageMediaType: blob.type || "image/jpeg", backgroundId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok || !data.backgroundDataUrl) {
        throw new Error(data.error || "Could not apply this background to all photos.");
      }
      const editedBlob = await (await fetch(data.backgroundDataUrl)).blob();
      const file = new File([editedBlob], `photo-${n + 1}-${backgroundId}.png`, { type: "image/png" });
      const url = await uploadPhoto(file);
      const patch = await authedFetch("/api/intake", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: current.id, photoIndex: n, photoUrl: url }),
      });
      const patched = await patch.json().catch(() => ({}));
      if (!patch.ok || !patched.ok) throw new Error(patched.error || "Could not save a background photo to this draft.");
      current = patched.item;
      setOpen(current);
    }
    setNotice(`Background applied to all ${current.photos.length} photos in this draft.`);
    if (preview?.id === current.id) await loadPreview(current.id); // Step 5: eBay preview shows the edited photos
    await load();
  }

  const waiting = items.filter((i) => i.status === "queued").length;

  return (
    <section style={{ background: PANEL, border: `1px solid ${RAISED}`, borderRadius: 14, padding: 16, marginBottom: 18, color: INK }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center", justifyContent: "space-between" }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 18 }}>Buddy Lounge: add a pile of items</h2>
          <p style={{ margin: "4px 0 0", color: MUTED, fontSize: 13 }}>Photos of items from around the house. The free buddies identify, write, price and draft each one. You approve. Nothing goes live until you post it.</p>
        </div>
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <label style={{ fontSize: 13, color: MUTED }}>Photos per item{" "}
            <select value={perItem} onChange={(e) => setPerItem(Number(e.target.value))} style={{ background: RAISED, color: INK, border: 0, borderRadius: 6, padding: "6px 8px" }}>
              {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={onPick} />
          <button type="button" disabled={Boolean(busy)} onClick={() => fileRef.current?.click()} style={{ background: AMBER, color: "#1a1206", border: 0, borderRadius: 8, padding: "9px 14px", fontWeight: 600, cursor: "pointer" }}>Choose photos</button>
          {waiting > 0 && !busy && <button type="button" onClick={run} style={{ background: RAISED, color: INK, border: 0, borderRadius: 8, padding: "9px 14px", cursor: "pointer" }}>Run {waiting} waiting</button>}
        </div>
      </div>
      {notice && <p style={{ color: GREEN, fontSize: 13, margin: "10px 0 0" }}>{notice}</p>}
      {picked.length > 1 && <button type="button" onClick={combine} style={{ background: AMBER, color: "#1a1206", border: 0, borderRadius: 8, padding: "10px 14px", fontWeight: 700, cursor: "pointer", marginTop: 12 }}>Make {picked.length} drafts one listing</button>}
      {busy && <p style={{ color: AMBER, fontSize: 13, margin: "10px 0 0" }}>{busy}</p>}
      {error && <p style={{ color: RED, fontSize: 13, margin: "10px 0 0" }}>{error}</p>}
      {items.length > 0 && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))", gap: 12, marginTop: 14 }}>
          {items.slice(0, 24).map((item) => {
            const [label, color] = STATUS[item.status] || ["", MUTED];
            const step = Math.max(STAGES.indexOf(item.stage), 0);
            const last = item.log[item.log.length - 1];
            return (
              <article key={item.id} style={{ background: RAISED, borderRadius: 12, padding: 12 }}>
                <label style={{ display: "flex", alignItems: "center", justifyContent: "flex-start", textAlign: "left", gap: 6, fontSize: 12, color: MUTED, marginBottom: 6 }}><input type="checkbox" checked={picked.includes(item.id)} onChange={() => toggle(item.id)} /> Same listing as others</label>
                <div style={{ display: "flex", gap: 10 }}>
                  <img src={item.photos[0]} alt="" width={64} height={64} onClick={() => openDraft(item)} style={{ objectFit: "cover", borderRadius: 8, flex: "none", cursor: "pointer" }} />
                  <div style={{ minWidth: 0 }}>
                    <strong onClick={() => openDraft(item)} style={{ fontSize: 14, display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", cursor: "pointer" }}>{item.draft.title || "Looking at the photos..."}</strong>
                    <span style={{ color, fontSize: 12 }}>● {label}</span>
                    <span style={{ color: MUTED, fontSize: 12 }}> · {item.photos.length} photos · step {Math.min(step + 1, 5)} of 5</span>
                  </div>
                </div>
                {item.price && <p style={{ margin: "8px 0 0", fontSize: 13 }}>{item.price.suggested ? `Suggested $${item.price.suggested}` : "No price found"} <span style={{ color: MUTED }}>{item.price.note}</span></p>}
                {item.price?.grades?.length > 0 && (
                  <div style={{ marginTop: 8, display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: 6 }}>
                    {item.price.grades.map((g) => (
                      <div key={g.label} style={{ background: "rgba(0,0,0,0.25)", borderRadius: 8, padding: "6px 8px", fontSize: 13 }}>
                        <div style={{ color: MUTED, fontSize: 11 }}>{g.label}</div>
                        <strong>{g.median != null ? `$${g.median}` : "No listings"}</strong>
                        {g.median != null && <span style={{ color: g.listings < 3 ? RED : MUTED, fontSize: 11 }}> · {g.listings} listed{g.listings < 3 ? ", shaky: check sold" : ""}</span>}
                        <div style={{ fontSize: 11 }}>
                          <a href={g.sold} target="_blank" rel="noopener noreferrer" style={{ color: AMBER }}>eBay sold</a>
                          {g.priceCharting && <> · <a href={g.priceCharting} target="_blank" rel="noopener noreferrer" style={{ color: AMBER }}>PriceCharting</a></>}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                {item.error && <p style={{ margin: "8px 0 0", fontSize: 12, color: RED }}>{item.error}</p>}
                {last && <p style={{ margin: "8px 0 0", fontSize: 12, color: MUTED }}>{last.boss}: {last.text}</p>}
                <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
                  {item.status === "needs_ok" && <button type="button" onClick={() => decide(item.id, "approve")} style={{ background: GREEN, color: "#0d1a12", border: 0, borderRadius: 6, padding: "6px 10px", cursor: "pointer", fontWeight: 600 }}>{item.stage === "review" ? "Approve" : "Looks right, keep going"}</button>}
                  {item.status === "stuck" && <button type="button" onClick={() => decide(item.id, "retry")} style={{ background: AMBER, color: "#1a1206", border: 0, borderRadius: 6, padding: "6px 10px", cursor: "pointer" }}>Try again</button>}
                  {item.ebayListing && <ListedOnEbay listing={item.ebayListing} onAddToStock={() => addToStock(item.id)} />}
                  {item.status === "approved" && !item.ebayListing && <button type="button" onClick={() => { openDraft(item); loadPreview(item.id); }} style={{ background: AMBER, color: "#1a1206", border: 0, borderRadius: 6, padding: "6px 10px", cursor: "pointer", fontWeight: 600 }}>See what eBay will show</button>}
                  {["needs_ok", "stuck"].includes(item.status) && <button type="button" onClick={() => decide(item.id, "reject")} style={{ background: "transparent", color: MUTED, border: `1px solid ${MUTED}`, borderRadius: 6, padding: "6px 10px", cursor: "pointer" }}>Reject</button>}
                </div>
              </article>
            );
          })}
        </div>
      )}
      {open && (
        <div role="dialog" aria-modal="true" aria-label={open.draft.title || "Draft"} onClick={() => setOpen(null)} style={{ position: "fixed", top: 0, right: 0, bottom: 0, left: 0, background: "rgba(0,0,0,0.8)", zIndex: 1000, overflowY: "auto", padding: 16 }}>
          <div onClick={(e) => e.stopPropagation()} style={{ maxWidth: 720, margin: "0 auto", background: PANEL, borderRadius: 14, padding: 16, color: INK }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "flex-start" }}>
              <h3 style={{ margin: 0, fontSize: 18 }}>{open.draft.title || "Draft"}</h3>
              <button type="button" onClick={() => setOpen(null)} style={{ background: RAISED, color: INK, border: 0, borderRadius: 8, padding: "8px 14px", cursor: "pointer", fontWeight: 700 }}>Close</button>
            </div>
            <p style={{ color: MUTED, fontSize: 13, margin: "6px 0 12px" }}>{(STATUS[open.status] || [""])[0]} · {open.photos.length} photos{open.price?.suggested ? ` · Suggested $${open.price.suggested}` : ""}</p>
            {open.ebayListing
              ? <div style={{ margin: "0 0 14px" }}><ListedOnEbay listing={open.ebayListing} onAddToStock={() => addToStock(open.id)} /></div>
              : preview && <EbayDraftPreview key={open.id} data={preview.data} error={preview.error} onUseShipping={(policyId) => saveShipping(open.id, policyId)} onPost={(check) => postToEbay(open.id, check)} />}
            <div style={{ display: "grid", gap: 10 }}>
              {open.photos.map((src, n) => (
                <div key={`${src}-${n}`}>
                  <img src={src} alt={`${open.draft.title || "Item"} photo ${n + 1}`} style={{ width: "100%", borderRadius: 10, background: "#000" }} />
                  <button
                    type="button"
                    onClick={() => setEditingPhoto(editingPhoto === n ? null : n)}
                    aria-pressed={editingPhoto === n}
                    style={{ background: RAISED, color: INK, border: `1px solid ${MUTED}`, borderRadius: 8, padding: "6px 12px", cursor: "pointer", fontWeight: 700, fontSize: 12, marginTop: 6 }}
                  >
                    Edit photo
                  </button>
                  {editingPhoto === n && (
                    <BackgroundRemovalTool
                      key={src}
                      imageUrl={src}
                      compact
                      onApply={(studioResult) => saveEditedDraftPhoto(n, studioResult).catch((e) => setError(e.message || "Could not save the edited photo."))}
                      onUndo={() => {}}
                      onApplyBackgroundToAll={applyBackgroundToAllDraft}
                    />
                  )}
                </div>
              ))}
            </div>
            {open.draft.description && <p style={{ fontSize: 14, lineHeight: 1.5, margin: "14px 0 0", whiteSpace: "pre-wrap" }}>{open.draft.description}</p>}
            {open.draft.condition && <p style={{ fontSize: 13, color: MUTED, margin: "8px 0 0" }}>Condition: {open.draft.condition}</p>}
            <h4 style={{ margin: "18px 0 8px", fontSize: 15 }}>Who sells this on eBay now</h4>
            <a
              href={`https://www.ebay.com/sch/i.html?_nkw=${encodeURIComponent((open.draft.title || "").slice(0, 80))}&LH_Sold=1&LH_Complete=1`}
              target="_blank"
              rel="noopener noreferrer"
              style={{ display: "inline-block", margin: "0 0 10px", padding: "9px 14px", borderRadius: 10, background: RAISED, color: "inherit", fontSize: 14, fontWeight: 600, textDecoration: "none" }}
            >
              See sold on eBay
            </a>
            {matches === null && <p style={{ color: MUTED, fontSize: 13 }}>Looking it up...</p>}
            {matches && !matches.length && <p style={{ color: MUTED, fontSize: 13 }}>No live eBay listings found for this one.</p>}
            <div style={{ display: "grid", gap: 8 }}>
              {(matches || []).slice(0, 12).map((m) => (
                <div key={m.itemId} style={{ display: "flex", gap: 10, alignItems: "center", background: RAISED, borderRadius: 10, padding: 8 }}>
                  {m.image && <img src={m.image} alt="" width={56} height={56} style={{ objectFit: "cover", borderRadius: 6, flex: "none" }} />}
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <a href={m.url} target="_blank" rel="noreferrer" style={{ color: INK, fontSize: 13, display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{m.title}</a>
                    <span style={{ color: MUTED, fontSize: 12 }}>${m.price} · {m.seller || "seller"}{m.condition ? ` · ${m.condition}` : ""}</span>
                  </div>
                  <button type="button" onClick={() => startFrom(m)} style={{ background: AMBER, color: "#1a1206", border: 0, borderRadius: 8, padding: "8px 10px", fontWeight: 700, cursor: "pointer", flex: "none" }}>Sell one like this</button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
