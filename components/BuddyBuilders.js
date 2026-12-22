import { useEffect, useState } from "react";
import { authedFetch } from "../lib/clientAuth";

const panel = { margin: "20px 0", padding: 16, border: "1px solid #40506a", borderRadius: 10, background: "#151e2d" };
const field = { width: "100%", padding: 9, borderRadius: 6, border: "1px solid #62718a", background: "#101827", color: "#f4f0e8", boxSizing: "border-box" };
const button = { padding: "8px 12px", borderRadius: 6, border: "1px solid #8995a6", background: "#263449", color: "#f4f0e8", cursor: "pointer" };

/** Saved chat list plus Josh-only sign-in takeover for Buddy's builder tabs. */
export default function BuddyBuilders() {
  const [chats, setChats] = useState([]);
  const [tabs, setTabs] = useState([]);
  const [forms, setForms] = useState({});
  const [view, setView] = useState(null);
  const [activeChatId, setActiveChatId] = useState("");
  const [humanText, setHumanText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function request(action, body = {}) {
    const response = await authedFetch("/api/buddy/builders", {
      method: body.method || "POST",
      headers: body.method === "GET" ? undefined : { "Content-Type": "application/json" },
      ...(body.method === "GET" ? {} : { body: JSON.stringify({ action, ...body }) }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.ok) throw new Error(result.error || "Buddy could not update the builder list.");
    return result;
  }

  function seedForms(list) {
    const next = {};
    for (const chat of list || []) next[chat.id] = { id: chat.id, name: chat.name, url: chat.url, account: chat.account || "" };
    setForms(next);
  }

  async function load() {
    try {
      const result = await request("", { method: "GET" });
      setChats(result.chats || []);
      setTabs(result.tabs || []);
      seedForms(result.chats || []);
      setError("");
    } catch (reason) {
      setError(reason.message || "Builder chats could not be loaded.");
    }
  }

  useEffect(() => { load(); }, []);

  function update(id, key, value) {
    setForms((old) => ({ ...old, [id]: { ...(old[id] || {}), [key]: value } }));
  }

  async function save(form) {
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await request("save-chat", form);
      setChats(result.chats || []); setTabs(result.tabs || []); seedForms(result.chats || []);
      setNotice(`${result.chat.name} was saved. Buddy will keep it in its own tab.`);
    } catch (reason) { setError(reason.message || "That builder chat could not be saved."); }
    finally { setBusy(false); }
  }

  function addChat() {
    const id = `new-${Date.now()}`;
    const chat = { id, name: "New builder", url: "", account: "" };
    setChats((old) => [...old, chat]);
    setForms((old) => ({ ...old, [id]: { id, name: "", url: "", account: "" } }));
  }

  async function remove(chat) {
    if (String(chat.id).startsWith("new-")) {
      setChats((old) => old.filter((item) => item.id !== chat.id));
      setForms((old) => { const next = { ...old }; delete next[chat.id]; return next; });
      return;
    }
    if (typeof window !== "undefined" && !window.confirm(`Remove ${chat.name} from Buddy's saved builder chats? This does not delete anything in the builder.`)) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await request("delete-chat", { id: chat.id });
      setChats(result.chats || []); setTabs(result.tabs || []); seedForms(result.chats || []);
      if (activeChatId === chat.id) { setActiveChatId(""); setView(null); }
      setNotice(`${chat.name} was removed from Buddy's saved list. Nothing was deleted from the builder.`);
    } catch (reason) { setError(reason.message || "That builder chat could not be removed."); }
    finally { setBusy(false); }
  }

  async function open(chat) {
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await request("open-tab", { chatId: chat.id });
      setActiveChatId(chat.id); setView(result.view); setTabs(result.tabs || []);
      setNotice(`Opened ${chat.name} in its own Buddy tab. Sign in yourself if the page asks.`);
    } catch (reason) { setError(reason.message || `Buddy could not open ${chat.name}.`); }
    finally { setBusy(false); }
  }

  async function refreshView() {
    if (!activeChatId) return;
    setBusy(true); setError("");
    try {
      const result = await request("read-tab", { chatId: activeChatId });
      setView(result.view); setTabs(result.tabs || []);
    } catch (reason) { setError(reason.message || "That builder tab could not be refreshed."); }
    finally { setBusy(false); }
  }

  async function clickImage(event) {
    if (!activeChatId || !event.currentTarget) return;
    const box = event.currentTarget.getBoundingClientRect();
    setBusy(true); setError("");
    try {
      const result = await request("human-click", {
        chatId: activeChatId,
        x: event.clientX - box.left,
        y: event.clientY - box.top,
        width: box.width,
        height: box.height,
      });
      setView(result.view); setTabs(result.tabs || []);
    } catch (reason) { setError(reason.message || "That click could not be sent to the builder tab."); }
    finally { setBusy(false); }
  }

  async function typeAsJosh(event) {
    event.preventDefault();
    if (!activeChatId || !humanText) return;
    const value = humanText;
    setHumanText("");
    setBusy(true); setError("");
    try {
      const result = await request("human-type", { chatId: activeChatId, text: value });
      setView(result.view); setTabs(result.tabs || []);
    } catch (reason) { setError(reason.message || "Text could not be entered in the builder tab."); }
    finally { setBusy(false); }
  }

  async function closeTab(chat) {
    setBusy(true); setError("");
    try {
      const result = await request("close-tab", { id: chat.id });
      setTabs(result.tabs || []);
      if (activeChatId === chat.id) { setActiveChatId(""); setView(null); }
    } catch (reason) { setError(reason.message || "That builder tab could not be closed."); }
    finally { setBusy(false); }
  }

  return (
    <section aria-label="Saved AI builder chats" style={panel}>
      <h2 style={{ marginTop: 0 }}>AI builder chats</h2>
      <p style={{ marginTop: 4 }}>Buddy uses its existing saved browser profile here. Sign in yourself once to Arena and AI Studio; Buddy will not type your password or sign-in codes. Each builder keeps its own tab.</p>
      {chats.map((chat) => {
        const form = forms[chat.id] || chat;
        const isOpen = tabs.some((tab) => tab.id === chat.id);
        return <article key={chat.id} style={{ padding: 12, margin: "12px 0", border: "1px solid #34445b", borderRadius: 8 }}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(180px,1fr))", gap: 8 }}>
            <label>Name<input aria-label={`${chat.name} chat name`} value={form.name || ""} onChange={(event) => update(chat.id, "name", event.target.value)} style={field} /></label>
            <label>Chat URL<input aria-label={`${chat.name} chat URL`} value={form.url || ""} onChange={(event) => update(chat.id, "url", event.target.value)} style={field} /></label>
            <label>Account (name or email)<input aria-label={`${chat.name} account`} value={form.account || ""} onChange={(event) => update(chat.id, "account", event.target.value)} style={field} /></label>
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 10 }}>
            <button type="button" disabled={busy} onClick={() => save(form)} style={button}>Save chat</button>
            <button type="button" disabled={busy || String(chat.id).startsWith("new-")} onClick={() => open(chat)} style={button}>{isOpen ? "Open this tab" : "Open for sign-in"}</button>
            {isOpen && <button type="button" disabled={busy} onClick={() => closeTab(chat)} style={button}>Close tab</button>}
            <button type="button" disabled={busy} onClick={() => remove(chat)} style={button}>Remove saved chat</button>
          </div>
        </article>;
      })}
      <button type="button" disabled={busy} onClick={addChat} style={button}>Add another builder chat</button>
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert" style={{ color: "#ffb3a5" }}>{error}</p>}
      {view && <section aria-label={`${view.label} sign-in tab`} style={{ marginTop: 16, padding: 12, border: "1px solid #58667c", borderRadius: 8 }}>
        <h3 style={{ margin: "0 0 6px" }}>{view.label} · Josh’s sign-in view</h3>
        <p>{view.title} · {view.url}</p>
        <p>Click the picture to control this tab yourself. Use the text box only for your manual sign-in; your entry goes to the open page and is not saved in Buddy’s chat, saved builder list, or logs. Buddy never fills it for you.</p>
        {view.screenshot && <img onClick={clickImage} src={`data:image/jpeg;base64,${view.screenshot}`} alt={`${view.label} browser screenshot; click to interact`} style={{ display: "block", width: "100%", maxWidth: 960, cursor: "crosshair", border: "1px solid #77849a", borderRadius: 6 }} />}
        <form onSubmit={typeAsJosh} style={{ display: "flex", gap: 8, marginTop: 10 }}>
          <input aria-label="Type into builder tab yourself" autoComplete="off" value={humanText} onChange={(event) => setHumanText(event.target.value)} placeholder="Type here only when you are personally signing in" style={{ ...field, flex: 1 }} />
          <button disabled={busy || !humanText} style={button}>Enter text</button>
        </form>
        <button type="button" disabled={busy} onClick={refreshView} style={{ ...button, marginTop: 8 }}>Refresh screenshot</button>
      </section>}
    </section>
  );
}
