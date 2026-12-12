"use client";

// components/BuddyBubble.js
// The Boss Buddy: a chat bubble in the corner of every signed-in page.
// It reads Josh's real inventory and sales through /api/buddy/chat, and
// anything that posts live or changes a price shows a confirm card first.
// Flat colours and tone steps only, matching the Assistant page's palette.

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/router";
import { authedFetch, getSession } from "../lib/clientAuth";
import { shrinkPhoto, fileToBase64 } from "../lib/shrinkPhoto";

const GROUND = "#0e1522";
const PANEL = "#151e2d";
const RAISED = "#1f2a3b";
const INK = "#f1e9d6";
const MUTED = "#8e9db3";
const AMBER = "#e0a84a";
const GREEN = "#6fbf8e";
const RED = "#e8917f";
const STORE_KEY = "boss_buddy_chat";
const HIDDEN_PATHS = ["/", "/login", "/terms", "/privacy", "/command"];

const hello = { role: "buddy", text: "Hi Josh. Ask what's in the Buddy Lounge, look up an item by name, or ask me to approve, reject, move, or price one. I'll show the exact change and wait for your confirmation. I can also help with stock, sales, and your item photos." };

export default function BuddyBubble() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [signedIn, setSignedIn] = useState(false);
  const [messages, setMessages] = useState([hello]);
  const [cards, setCards] = useState([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState("buddy");
  const endRef = useRef(null);
  const fileRef = useRef(null);
  const photos = useRef({}); // photo id -> { base64, mime } (kept in memory, too big for sessionStorage)

  useEffect(() => {
    setSignedIn(Boolean(getSession()?.accessToken));
    try {
      const saved = JSON.parse(sessionStorage.getItem(STORE_KEY) || "null");
      if (saved?.messages?.length) setMessages(saved.messages);
      if (saved?.cards) setCards(saved.cards);
    } catch {}
  }, [router.asPath]);

  useEffect(() => {
    try { sessionStorage.setItem(STORE_KEY, JSON.stringify({ messages: messages.slice(-30), cards })); } catch {}
    endRef.current?.scrollIntoView({ block: "end" });
  }, [messages, cards, open]);

  useEffect(() => {
    if (!signedIn) return undefined;
    let alive = true;
    let busyPoll = false;
    let cursor = Date.now();
    try { cursor = Number(sessionStorage.getItem("buddy_lounge_cursor")) || cursor; } catch {}
    const poll = async () => {
      if (busyPoll) return;
      busyPoll = true;
      try {
        const res = await authedFetch(`/api/buddy/lounge-updates?since=${encodeURIComponent(cursor)}`);
        const json = await res.json().catch(() => ({}));
        if (!alive || !json.ok) return;
        cursor = Number(json.now) || Date.now();
        try { sessionStorage.setItem("buddy_lounge_cursor", String(cursor)); } catch {}
        if (json.updates?.length) {
          let seen = {};
          try { seen = JSON.parse(sessionStorage.getItem("buddy_lounge_seen") || "{}"); } catch {}
          const fresh = json.updates.filter((item) => seen[item.id] !== item.updatedAt);
          for (const item of json.updates) seen[item.id] = item.updatedAt;
          try { sessionStorage.setItem("buddy_lounge_seen", JSON.stringify(seen)); } catch {}
          if (fresh.length) setMessages((list) => [...list, ...fresh.map((item) => ({
            role: "buddy",
            text: item.kind === "finished"
              ? `Buddy Lounge update: ${item.title} ${item.status === "approved" ? "was approved and remains a private draft" : "finished the queue and is ready for your review"}. Nothing was posted.`
              : `Buddy Lounge update: ${item.title} ${item.status === "stuck" ? "is stuck and needs your attention" : "needs your OK"} (${item.stage} step). Nothing was posted.`,
          }))]);
        }
      } catch { /* Lounge notifications are best-effort; chat itself remains available. */ }
      finally { busyPoll = false; }
    };
    poll();
    const timer = setInterval(poll, 12000);
    return () => { alive = false; clearInterval(timer); };
  }, [signedIn]);

  if (!signedIn || HIDDEN_PATHS.includes(router.pathname)) return null;

  const add = (m) => setMessages((list) => [...list, m]);

  async function send(event) {
    event.preventDefault();
    const text = draft.trim();
    if (!text || busy) return;
    setDraft("");
    const building = cards.find((c) => c.type === "variation" && c.state === "ask");
    if (building) { await editByChat(building, text); return; }
    const next = [...messages, { role: "user", text }];
    setMessages(next);
    setBusy(true);
    try {
      const res = await authedFetch("/api/buddy/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: next.slice(-12), page: router.pathname }),
      });
      const json = await res.json();
      if (!json.ok) { add({ role: "buddy", text: json.error || "Something went wrong.", tone: "error" }); return; }
      add({ role: "buddy", text: json.reply, note: json.savedLesson ? "Got it, I saved that lesson." : null, via: json.provider });
      if (typeof json.navigate === "string" && json.navigate.startsWith("/") && !json.navigate.startsWith("//")) router.push(json.navigate);
      if (json.actions?.length) setCards((list) => [...list, ...json.actions.map((a, i) => ({ ...a, id: `${Date.now()}-${i}`, state: "ask" }))]);
    } catch {
      add({ role: "buddy", text: "I could not reach the app. Try again.", tone: "error" });
    } finally {
      setBusy(false);
    }
  }

  async function sendPhoto(picked) {
    if (!picked || busy) return;
    setBusy(true);
    add({ role: "user", text: "📷 Photo" });
    try {
      const file = await shrinkPhoto(picked);
      const base64 = await fileToBase64(file);
      const mime = file.type || "image/jpeg";
      const res = await authedFetch("/api/buddy/photo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ imageBase64: base64, mediaType: mime }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) { add({ role: "buddy", text: json.error || "I couldn't read that photo.", tone: "error" }); return; }
      const id = `p-${Date.now()}`;
      photos.current[id] = { base64, mime };
      add({ role: "buddy", text: json.reply });
      setCards((list) => [...list, { id, type: "photo", kind: json.kind, title: json.title, fields: json.fields, draft: json.draft, state: "ask" }]);
    } catch {
      add({ role: "buddy", text: "I couldn't send that photo. Try again.", tone: "error" });
    } finally {
      setBusy(false);
    }
  }

  // A stack of photos: keep them in memory and ask Josh which way to go.
  async function sendStack(files) {
    if (busy) return;
    const list = files.slice(0, 50);
    setBusy(true);
    add({ role: "user", text: `📷 ${list.length} photos` });
    try {
      const shots = [];
      for (const picked of list) {
        const file = await shrinkPhoto(picked);
        shots.push({ base64: await fileToBase64(file), mime: file.type || "image/jpeg", name: picked.name || "photo.jpg" });
      }
      const id = `s-${Date.now()}`;
      photos.current[id] = shots;
      add({ role: "buddy", text: `Got ${shots.length} photos${files.length > 50 ? " (I kept the first 50)" : ""}. Run them through the pile, or build one variation listing with photos grouped by option?` });
      setCards((list2) => [...list2, { id, type: "stack", count: shots.length, perItem: 1, variationPerItem: 1, state: "ask" }]);
    } catch {
      add({ role: "buddy", text: "I couldn't read those photos. Try again.", tone: "error" });
    } finally {
      setBusy(false);
    }
  }

  async function uploadShot(shot) {
    const res = await authedFetch("/api/uploads/image", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ imageBase64: shot.base64, imageMediaType: shot.mime === "image/jpg" ? "image/jpeg" : shot.mime, imageFilename: shot.name }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.ok) throw new Error(json.error || "Photo upload failed");
    return json.url;
  }

  async function stackToPile(card) {
    const shots = photos.current[card.id];
    if (!shots) { setCard(card.id, { state: "failed", result: "The photos are gone after a reload. Send them again." }); return; }
    const per = Math.max(1, Number(card.perItem) || 1);
    setCard(card.id, { state: "working", result: "Uploading..." });
    try {
      let added = 0;
      for (let i = 0; i < shots.length; i += per) {
        const urls = [];
        for (const shot of shots.slice(i, i + per)) urls.push(await uploadShot(shot));
        const res = await authedFetch("/api/intake", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ photos: urls }) });
        const json = await res.json().catch(() => ({}));
        if (!res.ok || !json.ok) throw new Error(json.error || "Could not add to the pile");
        added += 1;
      }
      setCard(card.id, { state: "working", result: `${added} item${added === 1 ? "" : "s"} in the pile. The buddies are working...` });
      const run = await authedFetch("/api/intake/run", { method: "POST" });
      const out = await run.json().catch(() => ({}));
      if (!run.ok || !out.ok) throw new Error(out.error || "The buddies could not run. The items wait in the pile.");
      const recent = (out.items || []).slice(0, added);
      const lines = recent.map((it) => {
        const grades = (it.price?.grades || []).filter((g) => g.median != null).map((g) => `${g.label} $${g.median}`).join(", ");
        const price = grades || (it.price?.suggested ? `$${it.price.suggested}` : "no price yet");
        return `• ${it.draft?.title || "Still looking"}: ${price} (${it.status === "needs_ok" ? "needs your OK" : it.status})`;
      });
      setCard(card.id, { state: "done", result: `${added} item${added === 1 ? "" : "s"} in the pile as drafts. Nothing is live.\n${lines.join("\n")}\nApprove them in the Buddy Lounge on the Boss List page.` });
    } catch (e) {
      setCard(card.id, { state: "failed", result: e.message });
    }
  }

  async function stackToVariation(card) {
    const shots = photos.current[card.id];
    if (!shots) { setCard(card.id, { state: "failed", result: "The photos are gone after a reload. Send them again." }); return; }
    if (shots.length < 2) { setCard(card.id, { state: "failed", result: "A variation listing needs at least 2 photos." }); return; }
    const photosPerOption = Math.max(1, Number(card.variationPerItem) || 1);
    const optionCount = Math.ceil(shots.length / photosPerOption);
    if (optionCount < 2 || optionCount > 50) { setCard(card.id, { state: "failed", result: "Choose a group size that makes 2 to 50 options." }); return; }
    setCard(card.id, { state: "working", result: `Reading ${shots.length} photos as ${optionCount} options...` });
    try {
      const res = await authedFetch("/api/buddy/variation", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "suggest", photosPerOption, photos: shots.map((s) => ({ imageBase64: s.base64, mediaType: s.mime })) }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) throw new Error(json.error || "I couldn't read those photos.");
      setCard(card.id, { state: "done", result: "Building a variation listing below." });
      add({ role: "buddy", text: json.reply });
      const vid = `v-${Date.now()}`;
      photos.current[vid] = shots;
      setCards((list) => [...list, { id: vid, type: "variation", draft: json.draft, photosPerOption, editing: false, state: "ask" }]);
    } catch (e) {
      setCard(card.id, { state: "failed", result: e.message });
    }
  }

  async function editByChat(card, text) {
    setMessages((list) => [...list, { role: "user", text }]);
    setBusy(true);
    try {
      const res = await authedFetch("/api/buddy/variation", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "edit", draft: card.draft, instruction: text }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) { add({ role: "buddy", text: json.error || "I couldn't change that.", tone: "error" }); return; }
      setCard(card.id, { draft: json.draft });
      add({ role: "buddy", text: json.reply });
    } catch {
      add({ role: "buddy", text: "I could not reach the app. Try again.", tone: "error" });
    } finally {
      setBusy(false);
    }
  }

  const editDraft = (card, patch) => setCard(card.id, { draft: { ...card.draft, ...patch } });
  const editOption = (card, i, patch) => editDraft(card, { options: card.draft.options.map((o, j) => (j === i ? { ...o, ...patch } : o)) });

  async function saveVariation(card) {
    const shots = photos.current[card.id];
    if (!shots) { setCard(card.id, { state: "failed", result: "The photos are gone after a reload. Send them again." }); return; }
    setCard(card.id, { state: "working", result: "Uploading photos and saving the draft..." });
    try {
      const imageGroups = [];
      const per = Math.max(1, Number(card.photosPerOption) || 1);
      for (let i = 0; i < shots.length; i += per) {
        const groupUrls = [];
        for (const shot of shots.slice(i, i + per)) groupUrls.push(await uploadShot(shot));
        imageGroups.push(groupUrls);
      }
      const d = card.draft;
      const body = {
        parent: { title: d.title, description: d.description, condition: d.condition, category: d.category, image_urls: imageGroups.flat() },
        variations: d.options.map((o, i) => ({
          name: o.name, price: o.price === "" ? null : o.price, quantity: o.quantity,
          condition: o.condition || d.condition, image_urls: imageGroups[i] || [], attributes: { size: o.size, color: o.color },
        })),
        buying: { multiPick: false, bundles: [], lotSwitch: true },
      };
      const res = await authedFetch("/api/listings/variation-drafts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) throw new Error(json.error || "Could not save the draft.");
      setCard(card.id, { state: "done", result: `Saved as a draft (${json.parent_sku}). Nothing is live. Opening the listing screen.` });
      router.push(`/channels/create-listing?variation=${encodeURIComponent(json.parent_sku)}`);
    } catch (e) {
      setCard(card.id, { state: "failed", result: e.message });
    }
  }

  const setCard = (id, patch) => setCards((list) => list.map((c) => (c.id === id ? { ...c, ...patch } : c)));

  async function photoToVault(card) {
    const photo = photos.current[card.id];
    if (!photo) { setCard(card.id, { state: "failed", result: "The photo is gone after a reload. Send it again." }); return; }
    setCard(card.id, { state: "working" });
    try {
      const res = await authedFetch("/api/card-vault", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fields: { ...card.fields, identificationStatus: "confirmed" }, confirmed: true, location: "Unassigned", onHand: 1,
          frontImageBase64: photo.base64, frontImageMediaType: photo.mime, frontImageFilename: "card-front.jpg" }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) throw new Error(json.error || "Could not save to the vault.");
      setCard(card.id, { state: "done", result: "Saved to your vault." });
    } catch (e) {
      setCard(card.id, { state: "failed", result: e.message });
    }
  }

  async function photoToBossListers(card) {
    const photo = photos.current[card.id];
    if (!photo) { setCard(card.id, { state: "failed", result: "The photo is gone after a reload. Send it again." }); return; }
    setCard(card.id, { state: "working" });
    try {
      const res = await authedFetch("/api/inventory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...card.draft, imageBase64: photo.base64, imageMediaType: photo.mime, imageFilename: "photo.jpg" }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) throw new Error(json.error || "Could not save it to your stock.");
      const sku = json.product?.sku || card.draft.sku;
      setCard(card.id, { state: "done", result: "Saved to your stock. Opening the listing screen: pick sites and price there." });
      router.push(`/channels/create-listing?sku=${encodeURIComponent(sku)}`);
    } catch (e) {
      setCard(card.id, { state: "failed", result: e.message });
    }
  }

  async function confirm(card) {
    setCards((list) => list.map((c) => (c.id === card.id ? { ...c, state: "working" } : c)));
    try {
      const res = await authedFetch("/api/buddy/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: card }),
      });
      const json = await res.json();
      setCards((list) => list.map((c) => (c.id === card.id ? { ...c, state: json.ok ? "done" : "failed", result: json.message || json.error } : c)));
    } catch {
      setCards((list) => list.map((c) => (c.id === card.id ? { ...c, state: "failed", result: "Could not reach the app. Nothing changed." } : c)));
    }
  }

  const cancel = (card) => setCards((list) => list.map((c) => (c.id === card.id ? { ...c, state: "cancelled" } : c)));

  const field = { background: GROUND, color: INK, border: 0, borderRadius: 8, padding: "7px 9px", fontSize: 15, minWidth: 0 };
  const button = (bg, fg) => ({ background: bg, color: fg, border: 0, borderRadius: 999, padding: "9px 16px", fontSize: 14, fontWeight: 600, cursor: "pointer" });

  return (
    <div style={{ position: "fixed", right: 16, bottom: 16, zIndex: 9000, fontFamily: "inherit" }}>
      {open && (
        <section
          aria-label="Boss Buddy chat"
          style={{ width: "min(380px, calc(100vw - 32px))", height: "min(560px, calc(100vh - 96px))", marginBottom: 12, background: PANEL, color: INK, borderRadius: 18, display: "flex", flexDirection: "column", overflow: "hidden", boxShadow: "0 12px 40px rgba(0,0,0,0.45)" }}
        >
          <header style={{ background: RAISED, padding: "12px 16px", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <strong style={{ fontSize: 16 }}>Boss Buddy</strong>
            <span style={{ display: "flex", gap: 6 }}>
              <button type="button" onClick={() => setTab("buddy")} aria-pressed={tab === "buddy"} style={{ ...button(AMBER, GROUND), padding: "5px 12px", fontSize: 13 }}>BossListers</button>
              <button type="button" onClick={() => { setTab("buddy"); setDraft("What's in the Buddy Lounge?"); }} style={{ ...button(GROUND, INK), padding: "5px 12px", fontSize: 13 }}>Ask about Lounge</button>
            </span>
          </header>
          <div style={{ flex: 1, overflowY: "auto", padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
            {messages.map((m, i) => (
              <div key={i} style={{ alignSelf: m.role === "user" ? "flex-end" : "flex-start", maxWidth: "88%" }}>
                <div style={{ background: m.role === "user" ? AMBER : RAISED, color: m.role === "user" ? GROUND : m.tone === "error" ? RED : INK, borderRadius: 14, padding: "9px 13px", fontSize: 15, lineHeight: 1.45, whiteSpace: "pre-wrap" }}>{m.text}</div>
                {m.note && <div style={{ fontSize: 13, color: GREEN, marginTop: 4 }}>{m.note}</div>}
              </div>
            ))}
            {cards.filter((c) => c.state !== "cancelled").map((card) => (
              <div key={card.id} style={{ background: GROUND, borderRadius: 14, padding: 14 }}>
                <div style={{ fontSize: 13, color: AMBER, marginBottom: 6 }}>{card.type === "stack" ? `${card.count} photos` : card.type === "variation" ? "Variation listing (draft)" : card.type === "photo" ? (card.kind === "card" ? "Card read from your photo" : "Item read from your photo") : card.type === "lounge_action" ? `Needs your OK: ${card.operation} Lounge item` : card.type === "post_listing" ? "Needs your OK: goes live" : "Needs your OK: price change"}</div>
                {card.type !== "stack" && card.type !== "variation" && <div style={{ fontSize: 15, lineHeight: 1.45 }}>{card.type === "photo" ? card.title : card.summary}</div>}
                {card.type === "stack" && card.state === "ask" && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 6 }}>
                    <label style={{ fontSize: 13, color: MUTED }}>Photos per item in the pile{" "}
                      <select value={card.perItem} onChange={(e) => setCard(card.id, { perItem: Number(e.target.value) })} style={{ background: RAISED, color: INK, border: 0, borderRadius: 6, padding: "4px 6px" }}>
                        {[1, 2, 3, 4, 5, 6].map((n) => <option key={n} value={n}>{n}</option>)}
                      </select>
                    </label>
                    <label style={{ fontSize: 13, color: MUTED }}>Variation: photos per option in sent order (example: 5 photos × 10 options){" "}
                      <select value={card.variationPerItem || 1} onChange={(e) => setCard(card.id, { variationPerItem: Number(e.target.value) })} style={{ background: RAISED, color: INK, border: 0, borderRadius: 6, padding: "4px 6px" }}>
                        {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}
                      </select>
                    </label>
                    <button type="button" onClick={() => stackToPile(card)} style={button(AMBER, GROUND)}>Run them through the pile</button>
                    <button type="button" onClick={() => stackToVariation(card)} style={button(RAISED, INK)}>Build a variation listing</button>
                    <button type="button" onClick={() => cancel(card)} style={button(GROUND, MUTED)}>Cancel</button>
                  </div>
                )}
                {card.type === "variation" && (
                  <div style={{ fontSize: 14, lineHeight: 1.45 }}>
                    {card.editing && card.state === "ask" ? (
                      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                        <input aria-label="Main title" value={card.draft.title} onChange={(e) => editDraft(card, { title: e.target.value })} style={field} />
                        {card.draft.options.map((o, i) => (
                          <div key={i} style={{ background: RAISED, borderRadius: 10, padding: 8, display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                            <input aria-label={`Option ${i + 1} name`} value={o.name} onChange={(e) => editOption(card, i, { name: e.target.value })} style={{ ...field, gridColumn: "1 / 3" }} />
                            <input aria-label={`Option ${i + 1} size`} placeholder="Size" value={o.size || ""} onChange={(e) => editOption(card, i, { size: e.target.value || null })} style={field} />
                            <input aria-label={`Option ${i + 1} color`} placeholder="Color" value={o.color || ""} onChange={(e) => editOption(card, i, { color: e.target.value || null })} style={field} />
                            <select aria-label={`Option ${i + 1} condition`} value={o.condition || card.draft.condition || "Used"} onChange={(e) => editOption(card, i, { condition: e.target.value })} style={field}><option>New</option><option>Used</option><option>Unknown</option></select>
                            <input aria-label={`Option ${i + 1} quantity`} type="number" min="0" step="1" value={o.quantity} onChange={(e) => editOption(card, i, { quantity: e.target.value === "" ? 0 : Math.max(0, Math.floor(Number(e.target.value))) })} style={field} />
                            <input aria-label={`Option ${i + 1} price`} type="number" min="0" step="0.01" placeholder="Price $" value={o.price ?? ""} onChange={(e) => editOption(card, i, { price: e.target.value === "" ? null : Number(e.target.value) })} style={field} />
                          </div>
                        ))}
                      </div>
                    ) : (
                      <>
                        <strong>{card.draft.title}</strong>
                        {card.draft.options.map((o, i) => (
                          <div key={i} style={{ color: INK }}>{i + 1}. {o.name}{o.size ? `, size ${o.size}` : ""}{o.color ? `, ${o.color}` : ""}: {o.quantity} @ {o.price != null ? `$${Number(o.price).toFixed(2)}` : "no price"}</div>
                        ))}
                      </>
                    )}
                    {card.state === "ask" && (
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 10 }}>
                        <button type="button" onClick={() => saveVariation(card)} style={button(AMBER, GROUND)}>Save draft and open it</button>
                        <button type="button" onClick={() => setCard(card.id, { editing: !card.editing })} style={button(RAISED, INK)}>{card.editing ? "Done editing" : "Edit"}</button>
                        <button type="button" onClick={() => cancel(card)} style={button(GROUND, MUTED)}>Cancel</button>
                      </div>
                    )}
                    {card.state === "ask" && <div style={{ color: MUTED, fontSize: 12, marginTop: 6 }}>Or type a change below, like "option 2 is Red, 3 at $15".</div>}
                  </div>
                )}
                {card.type === "photo" && card.state === "ask" && (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 12 }}>
                    {card.kind === "card" && <button type="button" onClick={() => photoToVault(card)} style={button(RAISED, INK)}>Put in my vault</button>}
                    <button type="button" onClick={() => photoToBossListers(card)} style={button(AMBER, GROUND)}>Post to BossListers</button>
                  </div>
                )}
                {!["photo", "stack", "variation"].includes(card.type) && card.state === "ask" && (
                  <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                    <button type="button" onClick={() => confirm(card)} style={button(AMBER, GROUND)}>Confirm</button>
                    <button type="button" onClick={() => cancel(card)} style={button(RAISED, INK)}>Cancel</button>
                  </div>
                )}
                {card.state === "working" && <div style={{ marginTop: 10, color: MUTED, fontSize: 14, whiteSpace: "pre-wrap" }}>{card.result || "Working on it..."}</div>}
                {card.state === "done" && <div style={{ marginTop: 10, color: GREEN, fontSize: 14, whiteSpace: "pre-wrap" }}>Done. {card.result}</div>}
                {card.state === "failed" && <div style={{ marginTop: 10, color: RED, fontSize: 14 }}>Not done. {card.result}</div>}
              </div>
            ))}
            {busy && <div style={{ color: MUTED, fontSize: 14 }}>Thinking...</div>}
            <div ref={endRef} />
          </div>
          <form onSubmit={send} style={{ display: "flex", gap: 8, padding: 12, background: RAISED }}>
            <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(e) => { const files = [...(e.target.files || [])]; e.target.value = ""; if (files.length > 1) sendStack(files); else sendPhoto(files[0]); }} />
            <button type="button" aria-label="Send a photo" disabled={busy} onClick={() => fileRef.current?.click()} style={{ ...button(GROUND, INK), padding: "9px 12px" }}>📷</button>
            <input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              aria-label="Message the buddy"
              placeholder="What sold this week?"
              style={{ flex: 1, minWidth: 0, background: GROUND, color: INK, border: 0, borderRadius: 999, padding: "10px 14px", fontSize: 16 }}
            />
            <button type="submit" disabled={busy || !draft.trim()} style={{ ...button(AMBER, GROUND), opacity: busy || !draft.trim() ? 0.5 : 1 }}>Send</button>
          </form>
        </section>
      )}
      <div style={{ display: "flex", justifyContent: "flex-end" }}>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-label={open ? "Close Boss Buddy" : "Open Boss Buddy"}
          style={{ ...button(AMBER, GROUND), padding: "13px 20px", fontSize: 16, boxShadow: "0 6px 20px rgba(0,0,0,0.4)" }}
        >
          {open ? "Close" : "Buddy"}
        </button>
      </div>
    </div>
  );
}
