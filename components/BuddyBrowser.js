import { useCallback, useEffect, useRef, useState } from "react";
import { authedFetch } from "../lib/clientAuth";

const STATE_KEY = "boss_ebay_oauth_state";
const buttonStyle = { border: "1px solid #53627a", borderRadius: 8, padding: "9px 13px", background: "#1b2940", color: "#fff", cursor: "pointer" };

export default function BuddyBrowser() {
  const [browser, setBrowser] = useState(null);
  const [error, setError] = useState("");
  const [typing, setTyping] = useState("");
  const imageRef = useRef(null);
  const completing = useRef(false);

  const request = useCallback(async (action, extra = {}) => {
    const res = await authedFetch("/api/buddy/browser", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ...extra }),
    });
    const result = await res.json();
    if (!res.ok || !result.ok) throw new Error(result.error || "Buddy's browser could not complete that action.");
    setBrowser(result);
    return result;
  }, []);

  const start = useCallback(async () => {
    setError("");
    completing.current = false;
    try {
      let state;
      if (typeof crypto !== "undefined" && crypto.randomUUID) state = crypto.randomUUID();
      else if (typeof crypto !== "undefined" && crypto.getRandomValues) {
        const bytes = crypto.getRandomValues(new Uint8Array(16));
        bytes[6] = (bytes[6] & 0x0f) | 0x40;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
        state = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
      } else throw new Error("This browser cannot create a secure eBay connection state.");
      sessionStorage.setItem(STATE_KEY, state);
      await request("start", { state });
    } catch (e) { setError(e.message || "Could not start Buddy's browser."); }
  }, [request]);

  useEffect(() => {
    const listener = () => start();
    window.addEventListener("buddy-browser-start", listener);
    return () => window.removeEventListener("buddy-browser-start", listener);
  }, [start]);

  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const res = await authedFetch("/api/buddy/browser");
        const result = await res.json();
        if (!res.ok || !result.ok || !alive) return;
        setBrowser(result);
        if (result.callback?.code && !completing.current) {
          completing.current = true;
          const expectedState = sessionStorage.getItem(STATE_KEY);
          if (!expectedState || result.callback.state !== expectedState) throw new Error("The eBay return did not match the connection flow started in this tab. Nothing was saved.");
          sessionStorage.removeItem(STATE_KEY);
          const callback = await authedFetch("/api/channels/ebay/callback", {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: result.callback.code }),
          });
          const saved = await callback.json();
          if (!callback.ok || !saved.ok) throw new Error(saved.error || "eBay did not save the connection.");
          const completed = await request("complete", { state: expectedState });
          window.dispatchEvent(new Event("buddy-needs-josh-refresh"));
          setBrowser(completed);
        }
      } catch (e) {
        if (alive) setError(e.message || "Buddy's browser status could not refresh.");
      }
    };
    poll();
    const timer = setInterval(poll, 1200);
    return () => { alive = false; clearInterval(timer); };
  }, [request]);

  async function doAction(action, extra) {
    setError("");
    try { await request(action, extra); } catch (e) { setError(e.message || "Browser action failed."); }
  }

  function clickImage(event) {
    if (!imageRef.current) return;
    const rect = imageRef.current.getBoundingClientRect();
    doAction("click", { x: event.clientX - rect.left, y: event.clientY - rect.top, width: rect.width, height: rect.height });
  }

  async function sendTyping(event) {
    event.preventDefault();
    if (!typing) return;
    const value = typing;
    setTyping("");
    await doAction("type", { text: value });
  }

  const active = browser?.active;
  return (
    <section aria-label="Buddy's browser" style={{ margin: "22px 0", padding: 16, background: "#121c2b", border: "1px solid #39485e", borderRadius: 12, color: "#f4f0e8" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
        <div><h2 style={{ margin: "0 0 5px" }}>Buddy’s browser</h2><div style={{ color: "#bac5d5", fontSize: 14 }}>{active ? browser.message : "Buddy can open the eBay reconnect page here. Sign-in and consent always stay with you."}</div></div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {active && browser.mode !== "human" && <button type="button" style={buttonStyle} onClick={() => doAction("takeover")}>Take over</button>}
          {active && browser.mode === "human" && <button type="button" style={buttonStyle} onClick={() => doAction("giveback")}>Give back to Buddy</button>}
          {active && <button type="button" style={buttonStyle} onClick={() => { sessionStorage.removeItem(STATE_KEY); completing.current = false; doAction("cancel"); }}>Close browser</button>}
        </div>
      </div>
      {browser?.stage === "done" && <p role="status" style={{ marginTop: 12, padding: 10, background: "#163b30", borderRadius: 8 }}>{browser.message}</p>}
      {active && <>
        <div style={{ margin: "12px 0 8px", padding: "8px 10px", borderRadius: 7, background: "#202d40", fontSize: 13, overflowWrap: "anywhere" }}><b>Address</b> · {browser.url || "Opening…"} · <b>Control</b> · {browser.mode === "human" ? "You" : "Buddy"}</div>
        <div style={{ background: "#090e16", border: "1px solid #45546a", borderRadius: 8, overflow: "hidden", minHeight: 180, display: "grid", placeItems: "center" }}>
          {browser.screenshot ? <img ref={imageRef} src={`data:image/jpeg;base64,${browser.screenshot}`} alt="Live view of Buddy's browser" onClick={clickImage} style={{ display: "block", width: "100%", height: "auto", cursor: browser.mode === "human" ? "crosshair" : "default" }} /> : <p>Opening the browser…</p>}
        </div>
        {browser.mode === "human" && <form onSubmit={sendTyping} style={{ display: "flex", gap: 8, marginTop: 9 }}>
          <input aria-label="Type into the browser" value={typing} onChange={(e) => setTyping(e.target.value)} placeholder="Click a field in the browser, then type (your typing is not logged)" style={{ flex: 1, minWidth: 0, padding: 10, borderRadius: 7 }} />
          <button type="submit" style={buttonStyle}>Send keys</button>
        </form>}
        <div style={{ marginTop: 10 }}><b>What Buddy is doing</b><ol style={{ margin: "6px 0", paddingLeft: 22 }}>{(browser.log || []).slice(-8).map((item, index) => <li key={`${item.at}-${index}`}>{item.text}</li>)}</ol></div>
        <p style={{ margin: "8px 0 0", color: "#aebbd0", fontSize: 12 }}>Buddy never types passwords, card numbers or one-time codes, and never clicks pay, buy or delete. Only you can use the browser while it says “You”.</p>
      </>}
      {error && <p role="alert" style={{ color: "#ffb0a8" }}>{error}</p>}
    </section>
  );
}
