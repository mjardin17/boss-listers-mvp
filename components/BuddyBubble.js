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
const LOUNGE_URL = "http://127.0.0.1:3300";
const HIDDEN_PATHS = ["/", "/login", "/terms", "/privacy"];

const hello = { role: "buddy", text: "Hi Josh. Send me a photo of a card or item and I'll fill in the details and prices. Or ask about your stock or sales. I ask you before anything goes live." };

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

  if (!signedIn || HIDDEN_PATHS.includes(router.pathname)) return null;

  const add = (m) => setMessages((list) => [...list, m]);

  async function send(event) {
    event.preventDefault();
    const text = draft.trim();
    if (!text || busy) return;
    setDraft("");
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
              {[["buddy", "BossListers"], ["lounge", "Lounge"]].map(([id, label]) => (
                <button key={id} type="button" onClick={() => setTab(id)} aria-pressed={tab === id} style={{ ...button(tab === id ? AMBER : GROUND, tab === id ? GROUND : INK), padding: "5px 12px", fontSize: 13 }}>{label}</button>
              ))}
            </span>
          </header>
          {tab === "lounge" ? (
            <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
              <iframe title="Buddy Lounge" src={LOUNGE_URL} style={{ flex: 1, border: 0, background: GROUND }} />
              <a href={LOUNGE_URL} target="_blank" rel="noreferrer" style={{ padding: 10, textAlign: "center", color: AMBER, background: RAISED, fontSize: 14 }}>Open Buddy Lounge in its own tab (it runs on this PC)</a>
            </div>
          ) : (<>
          <div style={{ flex: 1, overflowY: "auto", padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
            {messages.map((m, i) => (
              <div key={i} style={{ alignSelf: m.role === "user" ? "flex-end" : "flex-start", maxWidth: "88%" }}>
                <div style={{ background: m.role === "user" ? AMBER : RAISED, color: m.role === "user" ? GROUND : m.tone === "error" ? RED : INK, borderRadius: 14, padding: "9px 13px", fontSize: 15, lineHeight: 1.45, whiteSpace: "pre-wrap" }}>{m.text}</div>
                {m.note && <div style={{ fontSize: 13, color: GREEN, marginTop: 4 }}>{m.note}</div>}
              </div>
            ))}
            {cards.filter((c) => c.state !== "cancelled").map((card) => (
              <div key={card.id} style={{ background: GROUND, borderRadius: 14, padding: 14 }}>
                <div style={{ fontSize: 13, color: AMBER, marginBottom: 6 }}>{card.type === "photo" ? (card.kind === "card" ? "Card read from your photo" : "Item read from your photo") : card.type === "post_listing" ? "Needs your OK: goes live" : "Needs your OK: price change"}</div>
                <div style={{ fontSize: 15, lineHeight: 1.45 }}>{card.type === "photo" ? card.title : card.summary}</div>
                {card.type === "photo" && card.state === "ask" && (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 12 }}>
                    {card.kind === "card" && <button type="button" onClick={() => photoToVault(card)} style={button(RAISED, INK)}>Put in my vault</button>}
                    <button type="button" onClick={() => photoToBossListers(card)} style={button(AMBER, GROUND)}>Post to BossListers</button>
                  </div>
                )}
                {card.type !== "photo" && card.state === "ask" && (
                  <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                    <button type="button" onClick={() => confirm(card)} style={button(AMBER, GROUND)}>Confirm</button>
                    <button type="button" onClick={() => cancel(card)} style={button(RAISED, INK)}>Cancel</button>
                  </div>
                )}
                {card.state === "working" && <div style={{ marginTop: 10, color: MUTED, fontSize: 14 }}>Working on it...</div>}
                {card.state === "done" && <div style={{ marginTop: 10, color: GREEN, fontSize: 14 }}>Done. {card.result}</div>}
                {card.state === "failed" && <div style={{ marginTop: 10, color: RED, fontSize: 14 }}>Not done. {card.result}</div>}
              </div>
            ))}
            {busy && <div style={{ color: MUTED, fontSize: 14 }}>Thinking...</div>}
            <div ref={endRef} />
          </div>
          <form onSubmit={send} style={{ display: "flex", gap: 8, padding: 12, background: RAISED }}>
            <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => { sendPhoto(e.target.files?.[0]); e.target.value = ""; }} />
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
          </>)}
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
