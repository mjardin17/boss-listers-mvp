"use client";

// pages/inbox.js
// The one inbox: every buyer message from every store, in one place.
//
// Each store is shown as Connected, Email only or Not connected, with what
// the owner has to do about it. Every conversation is tagged with the store,
// the buyer, the item and a status. A buyer who wrote on two shops is one
// buyer, and their whole history is shown together.
//
// Nothing is sent from here. A reply is written, shown, approved, and only
// then sent — and only when the owner presses OK. Stores with no message API
// get "Copy reply" and "Open on site" instead of a send button.

import { useCallback, useEffect, useMemo, useState } from "react";
import Head from "next/head";
import Link from "next/link";
import { authedFetch } from "../lib/clientAuth";

const INK = "#f1e9d6";
const MUTED = "#8e9db3";
const PANEL = "rgba(21,30,45,0.85)";
const EDGE = "#1f2a3b";
const AMBER = "#e0a84a";
const RED = "#e8917f";
const GREEN = "#6fbf8e";

const STORE_STATE_COLOUR = {
  connected: GREEN,
  email_only: AMBER,
  not_connected: MUTED,
  error: RED,
};

const CONVERSATION_STATE_COLOUR = {
  new: AMBER,
  needs_reply: RED,
  waiting_on_buyer: MUTED,
  done: GREEN,
};

const CONVERSATION_STATE_LABEL = {
  new: "New",
  needs_reply: "Needs reply",
  waiting_on_buyer: "Waiting on buyer",
  done: "Done",
};

const KIND_LABEL = {
  question: "Question",
  offer: "Offer",
  counter_offer: "Counter-offer",
  promise: "Promise",
  return: "Return",
  problem: "Problem",
  order: "Order",
  other: "Other",
};

function storeStateLabel(state) {
  if (state === "connected") return "Connected";
  if (state === "email_only") return "Email only";
  if (state === "error") return "Not working";
  return "Not connected";
}

function when(iso) {
  if (!iso) return "";
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return "";
  const diff = Date.now() - time;
  const minutes = Math.round(diff / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return new Date(time).toLocaleDateString();
}

function waitLabel(hours) {
  if (hours == null) return "";
  if (hours < 1) return "under an hour";
  if (hours < 48) return `${Math.round(hours)} h`;
  return `${Math.round(hours / 24)} d`;
}

function Panel({ title, badge, children, tone }) {
  return (
    <section style={{ background: PANEL, border: `1px solid ${EDGE}`, borderRadius: 14, padding: 16, minWidth: 0 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 10 }}>
        <h2 style={{ fontSize: 16, margin: 0, color: INK }}>{title}</h2>
        {badge != null && <span style={{ fontSize: 12, color: tone || MUTED, whiteSpace: "nowrap" }}>{badge}</span>}
      </div>
      <div style={{ marginTop: 12 }}>{children}</div>
    </section>
  );
}

function Empty({ children }) {
  return <p style={{ color: MUTED, fontSize: 13, margin: 0 }}>{children}</p>;
}

function Chip({ text, colour, title }) {
  return (
    <span
      title={title}
      style={{
        fontSize: 11,
        border: `1px solid ${colour ? `${colour}55` : EDGE}`,
        color: colour || MUTED,
        borderRadius: 999,
        padding: "2px 9px",
        whiteSpace: "nowrap",
      }}
    >
      {text}
    </span>
  );
}

function Button({ children, onClick, disabled, tone, solid, title }) {
  const background = solid ? tone : "transparent";
  const color = solid ? "#0c121c" : tone || INK;
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={title}
      style={{
        background,
        color,
        border: solid ? "none" : `1px solid ${EDGE}`,
        borderRadius: 9,
        padding: "7px 13px",
        cursor: disabled ? "default" : "pointer",
        fontSize: 13,
        fontWeight: solid ? 600 : 400,
        opacity: disabled ? 0.5 : 1,
      }}
    >
      {children}
    </button>
  );
}

export default function InboxPage() {
  const [data, setData] = useState(null);
  const [overview, setOverview] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [working, setWorking] = useState("");

  const [storeFilter, setStoreFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [buyerFilter, setBuyerFilter] = useState("");
  const [openId, setOpenId] = useState("");
  const [draft, setDraft] = useState(null);
  const [draftBody, setDraftBody] = useState("");
  const [draftNote, setDraftNote] = useState("");
  const [waitInput, setWaitInput] = useState("");
  const [copied, setCopied] = useState("");

  const load = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      const [inboxRes, overviewRes] = await Promise.all([
        authedFetch("/api/assistant/inbox"),
        authedFetch("/api/assistant/overview"),
      ]);
      const inboxJson = await inboxRes.json();
      const overviewJson = await overviewRes.json();
      if (!inboxJson.ok) {
        setError(inboxJson.error || "Could not load the inbox.");
        return;
      }
      setData(inboxJson);
      setOverview(overviewJson.ok ? overviewJson : null);
      setWaitInput(String(inboxJson.waitHours ?? 12));
    } catch (err) {
      setError("Could not reach the server.");
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const conversations = data?.conversations || [];
  const stores = data?.stores || [];
  const buyers = data?.buyers || [];

  const filtered = useMemo(() => {
    const needle = buyerFilter.trim().toLowerCase();
    return conversations.filter((conversation) => {
      if (storeFilter !== "all" && conversation.store !== storeFilter) return false;
      if (statusFilter !== "all" && conversation.status !== statusFilter) return false;
      if (needle && !conversation.buyer.toLowerCase().includes(needle) && !conversation.subject.toLowerCase().includes(needle)) {
        return false;
      }
      return true;
    });
  }, [conversations, storeFilter, statusFilter, buyerFilter]);

  const writeReply = async (conversation) => {
    setWorking(conversation.id);
    setDraftNote("");
    setNote("");
    try {
      const res = await authedFetch("/api/assistant/draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversationId: conversation.id }),
      });
      const json = await res.json();
      if (!json.ok) {
        setDraftNote(json.error || "No reply could be written.");
        return;
      }
      setDraft(json.draft);
      setDraftBody(json.draft.body);
      setOpenId(conversation.id);
      const unknown = json.unknownNumbers || [];
      if (unknown.length) {
        setDraftNote(`Check these numbers before sending: ${unknown.join(", ")}`);
      }
    } catch (err) {
      setDraftNote("Could not reach the server.");
    } finally {
      setWorking("");
    }
  };

  const decide = async (action, current) => {
    const confirmation = action === "approve" ? "APPROVE" : action === "send" ? "SEND" : "";
    setWorking(current.id);
    setDraftNote("");
    try {
      const res = await authedFetch("/api/assistant/decision", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, draftId: current.id, body: draftBody, confirmation }),
      });
      const json = await res.json();
      if (!json.ok) {
        setDraftNote(json.error || "That did not work.");
        await load();
        return;
      }
      setDraftNote(json.message || "Done.");
      if (action === "discard") {
        setDraft(null);
        setDraftBody("");
      } else if (json.draft) {
        setDraft(json.draft);
        setDraftBody(json.draft.body);
      }
      await load();
    } catch (err) {
      setDraftNote("Could not reach the server.");
    } finally {
      setWorking("");
    }
  };

  const setStatus = async (conversation, status) => {
    setWorking(conversation.id);
    try {
      const res = await authedFetch("/api/assistant/conversation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversationId: conversation.id, status }),
      });
      const json = await res.json();
      if (!json.ok) {
        setNote(json.error || "That did not work.");
        return;
      }
      setNote("");
      await load();
    } catch (err) {
      setNote("Could not reach the server.");
    } finally {
      setWorking("");
    }
  };

  const saveWait = async () => {
    setWorking("wait");
    try {
      const res = await authedFetch("/api/assistant/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ waitHours: Number(waitInput) }),
      });
      const json = await res.json();
      if (!json.ok) {
        setNote(json.error || "That did not work.");
        return;
      }
      setNote(json.message || "Saved.");
      await load();
    } catch (err) {
      setNote("Could not reach the server.");
    } finally {
      setWorking("");
    }
  };

  const copyReply = async (conversation) => {
    const text = draft ? draft.body : "";
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        setCopied(conversation.id);
        setTimeout(() => setCopied(""), 2500);
      } else {
        setNote("Copying is not available in this browser. Select the text and copy it.");
      }
    } catch (err) {
      setNote("Could not copy. Select the text and copy it.");
    }
  };

  const unanswered = data?.unansweredByStore || {};
  const waitingTotal = Object.values(unanswered).reduce((sum, count) => sum + Number(count || 0), 0);
  const overdueIds = data?.overdue || [];
  const morning = overview?.morningList;

  return (
    <>
      <Head>
        <title>Inbox · Jardins Outpost</title>
        <meta name="theme-color" content="#0c121c" />
      </Head>
      <main
        style={{
          minHeight: "100vh",
          background: "linear-gradient(rgba(12,18,28,0.9), rgba(12,18,28,0.96)), url(/home-bg.jpg) center top / cover fixed no-repeat, #0c121c",
          color: INK,
          padding: "28px 18px 60px",
          fontFamily: "system-ui, sans-serif",
        }}
      >
        <div style={{ maxWidth: 1120, margin: "0 auto" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <div>
              <h1 style={{ fontSize: 26, margin: "0 0 4px" }}>One inbox</h1>
              <p style={{ margin: 0, fontSize: 13, color: MUTED }}>
                <Link href="/assistant" style={{ color: MUTED }}>← back to the assistant</Link>
              </p>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <Button onClick={load} disabled={busy}>{busy ? "Reading the accounts…" : "Refresh"}</Button>
            </div>
          </div>

          {error && <p style={{ color: RED, marginTop: 18 }}>{error}</p>}
          {note && <p style={{ color: AMBER, marginTop: 12, fontSize: 13 }}>{note}</p>}

          {data && (
            <p style={{ color: MUTED, fontSize: 14, marginTop: 16 }}>
              {waitingTotal} buyer message{waitingTotal === 1 ? "" : "s"} waiting across {stores.filter((s) => s.unanswered > 0).length} store
              {stores.filter((s) => s.unanswered > 0).length === 1 ? "" : "s"}.
              {overdueIds.length ? ` ${overdueIds.length} waiting too long.` : ""} Read {when(data.generatedAt)}.
            </p>
          )}

          {/* --------------------------------------------- store panel */}
          <div style={{ marginTop: 18 }}>
            <Panel title="Stores" badge={`${stores.filter((s) => s.state === "connected").length} connected`}>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 12 }}>
                {stores.map((store) => (
                  <div key={store.id} style={{ borderTop: "1px solid #18222f", paddingTop: 10 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "baseline" }}>
                      <span style={{ fontSize: 14 }}>{store.label}</span>
                      <span style={{ fontSize: 12, color: STORE_STATE_COLOUR[store.state] || MUTED, whiteSpace: "nowrap" }}>
                        ● {storeStateLabel(store.state)}
                      </span>
                    </div>
                    <p style={{ fontSize: 12, color: MUTED, margin: "6px 0 0" }}>{store.detail}</p>
                    <div style={{ marginTop: 6, display: "flex", gap: 6, flexWrap: "wrap" }}>
                      {store.apiName ? <Chip text={store.apiName} /> : <Chip text="No message API" colour={AMBER} />}
                      <Chip
                        text={store.messageSource === "api" ? "Read by API" : "Read by email"}
                        colour={store.messageSource === "api" ? GREEN : AMBER}
                      />
                      <Chip text={store.sendMode === "api" ? "Can send by API" : "Reply by hand"} colour={store.sendMode === "api" ? GREEN : AMBER} />
                      {store.unanswered > 0 && <Chip text={`${store.unanswered} waiting`} colour={RED} />}
                    </div>
                    {store.connectSteps?.length > 0 && (
                      <div style={{ marginTop: 8 }}>
                        <div style={{ fontSize: 11, color: MUTED, marginBottom: 3 }}>To connect this store</div>
                        <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, color: "#c9d2e0" }}>
                          {store.connectSteps.map((step) => (
                            <li key={step}>{step}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {store.inboxUrl && (
                      <a
                        href={store.inboxUrl}
                        target="_blank"
                        rel="noreferrer"
                        style={{ display: "inline-block", marginTop: 8, fontSize: 12, color: AMBER }}
                      >
                        Open on site →
                      </a>
                    )}
                  </div>
                ))}
              </div>
            </Panel>
          </div>

          {/* --------------------------------------- morning + waiting */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", gap: 14, marginTop: 18 }}>
            <Panel title="Waiting per store" badge={morning ? "morning list" : ""}>
              {!morning ? (
                <Empty>The morning list is not loaded yet.</Empty>
              ) : Object.keys(unanswered).length === 0 ? (
                <Empty>No buyer messages are waiting.</Empty>
              ) : (
                Object.entries(unanswered)
                  .sort((a, b) => b[1] - a[1])
                  .map(([store, count]) => (
                    <div key={store} style={{ borderTop: "1px solid #18222f", padding: "8px 0", display: "flex", justifyContent: "space-between", gap: 10 }}>
                      <span style={{ fontSize: 14 }}>{store}</span>
                      <span style={{ fontSize: 13, color: count > 0 ? AMBER : MUTED }}>{count}</span>
                    </div>
                  ))
              )}
            </Panel>

            <Panel title="How long to wait" badge={`${data?.waitHours ?? 12} hours`}>
              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <input
                  type="number"
                  min="1"
                  max="720"
                  value={waitInput}
                  onChange={(event) => setWaitInput(event.target.value)}
                  aria-label="Waiting time in hours"
                  style={{
                    width: 90,
                    background: "#0e1622",
                    color: INK,
                    border: `1px solid ${EDGE}`,
                    borderRadius: 8,
                    padding: "7px 9px",
                    fontSize: 14,
                  }}
                />
                <span style={{ fontSize: 13, color: MUTED }}>hours before a buyer is called out</span>
                <Button onClick={saveWait} disabled={working === "wait"}>Save</Button>
              </div>
              {overdueIds.length > 0 && (
                <p style={{ fontSize: 12, color: RED, marginTop: 10 }}>
                  {overdueIds.length} conversation{overdueIds.length === 1 ? " has" : "s have"} waited longer than that.
                </p>
              )}
            </Panel>
          </div>

          {/* ------------------------------------------------- filters */}
          <div style={{ marginTop: 18, display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <select
              value={storeFilter}
              onChange={(event) => setStoreFilter(event.target.value)}
              style={{ background: "#0e1622", color: INK, border: `1px solid ${EDGE}`, borderRadius: 9, padding: "7px 10px", fontSize: 13 }}
            >
              <option value="all">Every store</option>
              {stores.map((store) => (
                <option key={store.id} value={store.id}>
                  {store.label}
                </option>
              ))}
            </select>
            <select
              value={statusFilter}
              onChange={(event) => setStatusFilter(event.target.value)}
              style={{ background: "#0e1622", color: INK, border: `1px solid ${EDGE}`, borderRadius: 9, padding: "7px 10px", fontSize: 13 }}
            >
              <option value="all">Every status</option>
              {Object.entries(CONVERSATION_STATE_LABEL).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
            <input
              value={buyerFilter}
              onChange={(event) => setBuyerFilter(event.target.value)}
              placeholder="Find a buyer…"
              aria-label="Find a buyer"
              style={{
                background: "#0e1622",
                color: INK,
                border: `1px solid ${EDGE}`,
                borderRadius: 9,
                padding: "7px 10px",
                fontSize: 13,
                minWidth: 180,
              }}
            />
            <span style={{ fontSize: 12, color: MUTED }}>{filtered.length} of {conversations.length} shown</span>
          </div>

          {/* -------------------------------------------------- inbox */}
          <div style={{ marginTop: 14 }}>
            <Panel title="All buyer messages" badge={`${filtered.length} conversation${filtered.length === 1 ? "" : "s"}`}>
              {!filtered.length ? (
                <Empty>
                  {conversations.length
                    ? "No conversation matches the filters."
                    : "No buyer messages yet. Connect a store above, or let the stores email you and the mailbox will pick them up."}
                </Empty>
              ) : (
                filtered.map((conversation) => {
                  const open = openId === conversation.id;
                  const stateColour = CONVERSATION_STATE_COLOUR[conversation.status] || MUTED;
                  const last = conversation.messages[conversation.messages.length - 1];
                  const history = buyers.find((row) => row.buyerKey === conversation.buyerKey);
                  return (
                    <div key={conversation.id} style={{ borderTop: "1px solid #18222f", padding: "12px 0" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap", alignItems: "baseline" }}>
                        <div style={{ fontSize: 14 }}>
                          {conversation.buyer}
                          {conversation.unread ? <span style={{ color: AMBER }}> ● new</span> : null}
                        </div>
                        <div style={{ fontSize: 12, color: MUTED }}>
                          {when(conversation.lastMessageAt)}
                          {conversation.waitingHours > 0 ? ` · waiting ${waitLabel(conversation.waitingHours)}` : ""}
                        </div>
                      </div>

                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 7 }}>
                        <Chip text={conversation.store} colour={AMBER} />
                        <Chip text={CONVERSATION_STATE_LABEL[conversation.status]} colour={stateColour} />
                        <Chip text={KIND_LABEL[conversation.kind] || "Other"} />
                        <Chip text={conversation.via === "email" ? "From email" : "From API"} />
                        {conversation.itemTitle && <Chip text={conversation.itemTitle} />}
                        {conversation.listingId && <Chip text={`SKU ${conversation.listingId}`} />}
                        {conversation.overdue && <Chip text="Waiting too long" colour={RED} />}
                        {history && history.stores.length > 1 && (
                          <Chip text={`Also on ${history.stores.filter((s) => s !== conversation.store).join(", ")}`} colour={GREEN} />
                        )}
                      </div>

                      {last && (
                        <p style={{ fontSize: 13, color: "#c9d2e0", margin: "8px 0", whiteSpace: "pre-wrap" }}>
                          {last.body.length > 320 ? `${last.body.slice(0, 319)}…` : last.body}
                        </p>
                      )}

                      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                        <Button onClick={() => setOpenId(open ? "" : conversation.id)}>
                          {open ? "Hide" : "Open"}
                        </Button>
                        <Button onClick={() => writeReply(conversation)} disabled={working === conversation.id}>
                          {working === conversation.id ? "Writing…" : "Write a reply"}
                        </Button>
                        {conversation.openUrl && (
                          <a href={conversation.openUrl} target="_blank" rel="noreferrer" style={{ fontSize: 12, color: AMBER, alignSelf: "center" }}>
                            Open on site →
                          </a>
                        )}
                        {conversation.manualReplyOnly && (
                          <span style={{ fontSize: 12, color: MUTED, alignSelf: "center" }}>
                            No message API on this store — copy the reply and send it there.
                          </span>
                        )}
                        {conversation.draft && (
                          <span style={{ fontSize: 12, color: MUTED }}>
                            Draft ready ({conversation.draft.provider}) — {conversation.draft.status}
                          </span>
                        )}
                      </div>

                      {/* ---------------------------------- the thread */}
                      {open && (
                        <div style={{ marginTop: 12, border: `1px solid ${EDGE}`, borderRadius: 10, padding: 12 }}>
                          <div style={{ fontSize: 12, color: MUTED, marginBottom: 6 }}>Full history</div>
                          {conversation.messages.map((message) => (
                            <div
                              key={message.id}
                              style={{
                                borderTop: "1px solid #18222f",
                                padding: "8px 0",
                                fontSize: 13,
                                color: message.direction === "out" ? GREEN : "#c9d2e0",
                              }}
                            >
                              <div style={{ fontSize: 11, color: MUTED }}>
                                {message.direction === "out" ? "You" : message.from} · {when(message.receivedAt)}
                              </div>
                              <div style={{ whiteSpace: "pre-wrap" }}>{message.body}</div>
                            </div>
                          ))}

                          <div style={{ marginTop: 12 }}>
                            <div style={{ fontSize: 12, color: MUTED, marginBottom: 6 }}>Put this conversation at</div>
                            <div style={{ display: "flex", gap: 7, flexWrap: "wrap" }}>
                              {Object.entries(CONVERSATION_STATE_LABEL).map(([key, label]) => (
                                <Button
                                  key={key}
                                  onClick={() => setStatus(conversation, key)}
                                  disabled={working === conversation.id || conversation.status === key}
                                  tone={CONVERSATION_STATE_COLOUR[key]}
                                >
                                  {label}
                                </Button>
                              ))}
                            </div>
                          </div>

                          {/* ------------------------------- the draft */}
                          {draft && draft.conversationId === conversation.id && (
                            <div style={{ marginTop: 14, borderTop: `1px solid ${EDGE}`, paddingTop: 12 }}>
                              <label style={{ fontSize: 12, color: MUTED }} htmlFor={`draft-${conversation.id}`}>
                                Reply — change the words if you like
                              </label>
                              <textarea
                                id={`draft-${conversation.id}`}
                                value={draftBody}
                                onChange={(event) => setDraftBody(event.target.value)}
                                rows={7}
                                style={{
                                  width: "100%",
                                  marginTop: 6,
                                  background: "#0e1622",
                                  color: INK,
                                  border: `1px solid ${EDGE}`,
                                  borderRadius: 8,
                                  padding: 10,
                                  fontSize: 14,
                                  fontFamily: "inherit",
                                  boxSizing: "border-box",
                                }}
                              />
                              {draftNote && <p style={{ fontSize: 12, color: AMBER, margin: "8px 0 0" }}>{draftNote}</p>}

                              <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
                                <Button onClick={() => decide("approve", draft)} disabled={!!working}>
                                  Approve it
                                </Button>
                                {conversation.manualReplyOnly ? (
                                  <>
                                    <Button onClick={() => copyReply(conversation)} tone={AMBER}>
                                      {copied === conversation.id ? "Copied" : "Copy reply"}
                                    </Button>
                                    {conversation.openUrl && (
                                      <a href={conversation.openUrl} target="_blank" rel="noreferrer" style={{ fontSize: 13, color: AMBER, alignSelf: "center" }}>
                                        Open on site →
                                      </a>
                                    )}
                                  </>
                                ) : (
                                  <Button
                                    onClick={() => decide("send", draft)}
                                    solid
                                    tone={GREEN}
                                    disabled={!!working || draft.status !== "approved"}
                                    title={draft.status !== "approved" ? "Approve it first" : "Send this reply"}
                                  >
                                    OK, send it
                                  </Button>
                                )}
                                <Button onClick={() => decide("discard", draft)} disabled={!!working} tone={RED}>
                                  Throw away
                                </Button>
                              </div>
                              <p style={{ fontSize: 12, color: MUTED, margin: "8px 0 0" }}>
                                {conversation.manualReplyOnly
                                  ? "This store has no message API, so nothing can be sent from here. Copy the words and send them on the store's site."
                                  : "Nothing is sent until you press OK. Approving teaches the assistant your words."}
                              </p>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </Panel>
          </div>

          {/* ------------------------------------------------- buyers */}
          <div style={{ marginTop: 18 }}>
            <Panel title="Buyers" badge={`${buyers.length} seen`}>
              {!buyers.length ? (
                <Empty>No buyers have written yet.</Empty>
              ) : (
                buyers.slice(0, 40).map((buyer) => (
                  <div key={buyer.buyerKey} style={{ borderTop: "1px solid #18222f", padding: "8px 0" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                      <span style={{ fontSize: 14 }}>{buyer.buyer}</span>
                      <span style={{ fontSize: 12, color: MUTED }}>
                        {buyer.messageCount} message{buyer.messageCount === 1 ? "" : "s"} · {buyer.stores.join(", ")}
                      </span>
                    </div>
                    <div style={{ marginTop: 5, display: "flex", gap: 6, flexWrap: "wrap" }}>
                      {buyer.conversations.map((conversation) => (
                        <Chip
                          key={conversation.id}
                          text={`${conversation.store}: ${conversation.subject.slice(0, 42)}`}
                          colour={CONVERSATION_STATE_COLOUR[conversation.status]}
                        />
                      ))}
                    </div>
                  </div>
                ))
              )}
            </Panel>
          </div>

          <p style={{ color: "#4a5a72", fontSize: 12, marginTop: 26 }}>
            Private. Visible only to the owner account. The assistant never sends, posts or changes anything without your OK.
          </p>
        </div>
      </main>
    </>
  );
}
