"use client";

// pages/assistant.js
// The Jardins Assistant: the owner's daily screen for Jardins Outpost.
//
// It reads the real accounts (eBay, Whatnot, the mailbox), writes the
// morning list, keeps the promise book, and drafts replies in the owner's
// own voice.
//
// It never sends anything on its own. A reply is written, shown, approved,
// and only then sent — and only when the owner presses OK.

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

const STATE_COLOUR = {
  connected: GREEN,
  error: RED,
  not_connected: MUTED,
  not_available: AMBER,
};

function stateLabel(state) {
  if (state === "connected") return "Connected";
  if (state === "not_connected") return "Not connected";
  if (state === "not_available") return "Not available";
  return "Problem";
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

function money(value, currency) {
  if (value == null) return "";
  return `${currency || "USD"} ${Number(value).toFixed(2)}`;
}

function Panel({ title, badge, children, tone }) {
  return (
    <section
      style={{
        background: PANEL,
        border: `1px solid ${EDGE}`,
        borderRadius: 14,
        padding: 16,
        minWidth: 0,
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 10 }}>
        <h2 style={{ fontSize: 16, margin: 0, color: INK }}>{title}</h2>
        {badge != null && (
          <span style={{ fontSize: 12, color: tone || MUTED, whiteSpace: "nowrap" }}>{badge}</span>
        )}
      </div>
      <div style={{ marginTop: 12 }}>{children}</div>
    </section>
  );
}

function Empty({ children }) {
  return <p style={{ color: MUTED, fontSize: 13, margin: 0 }}>{children}</p>;
}

export default function AssistantPage() {
  const [overview, setOverview] = useState(null);
  const [messages, setMessages] = useState([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [openDraft, setOpenDraft] = useState(null);
  const [draftBody, setDraftBody] = useState("");
  const [draftNote, setDraftNote] = useState("");
  const [working, setWorking] = useState("");

  const load = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      const [overviewRes, messagesRes] = await Promise.all([
        authedFetch("/api/assistant/overview"),
        authedFetch("/api/assistant/messages"),
      ]);
      const overviewJson = await overviewRes.json();
      const messagesJson = await messagesRes.json();
      if (!overviewJson.ok) {
        setError(overviewJson.error || "Could not load the morning list.");
        return;
      }
      setOverview(overviewJson);
      setMessages(messagesJson.ok ? messagesJson.messages : []);
    } catch (err) {
      setError("Could not reach the server.");
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const morning = overview?.morningList;
  const connections = overview?.connections || [];

  const writeReply = async (messageId) => {
    setWorking(messageId);
    setDraftNote("");
    try {
      const res = await authedFetch("/api/assistant/draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messageId }),
      });
      const json = await res.json();
      if (!json.ok) {
        setDraftNote(json.error || "No reply could be written.");
        return;
      }
      setOpenDraft(json.draft);
      setDraftBody(json.draft.body);
      const unknown = json.unknownNumbers || [];
      if (unknown.length) {
        setDraftNote(`Check these numbers before sending: ${unknown.join(", ")}`);
      }
      await load();
    } catch (err) {
      setDraftNote("Could not reach the server.");
    } finally {
      setWorking("");
    }
  };

  const decide = async (action, draft) => {
    const confirmation = action === "approve" ? "APPROVE" : action === "send" ? "SEND" : "";
    setWorking(draft.id);
    setDraftNote("");
    try {
      const res = await authedFetch("/api/assistant/decision", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, draftId: draft.id, body: draftBody, confirmation }),
      });
      const json = await res.json();
      if (!json.ok) {
        setDraftNote(json.error || "That did not work.");
        await load();
        return;
      }
      setDraftNote(json.message || "Done.");
      if (action === "discard") {
        setOpenDraft(null);
        setDraftBody("");
      } else if (json.draft) {
        setOpenDraft(json.draft);
        setDraftBody(json.draft.body);
      }
      await load();
    } catch (err) {
      setDraftNote("Could not reach the server.");
    } finally {
      setWorking("");
    }
  };

  const markPromise = async (id, action) => {
    setWorking(id);
    try {
      await authedFetch("/api/assistant/promises", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, id }),
      });
      await load();
    } catch (err) {
      setError("Could not reach the server.");
    } finally {
      setWorking("");
    }
  };

  const voice = overview?.voice;
  const ai = overview?.ai || [];
  const promises = overview?.promises || [];

  const openPromiseCount = useMemo(
    () => promises.filter((row) => row.promise.status === "open").length,
    [promises],
  );

  return (
    <>
      <Head>
        <title>Jardins Assistant · Jardins Outpost</title>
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
        <div style={{ maxWidth: 1080, margin: "0 auto" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <div>
              <h1 style={{ fontSize: 26, margin: "0 0 4px" }}>Jardins Assistant</h1>
              <p style={{ margin: 0, fontSize: 13, color: MUTED }}>
                <Link href="/" style={{ color: MUTED }}>← back to the outpost</Link>
                {" · "}
                <Link href="/inbox" style={{ color: MUTED }}>one inbox for every store</Link>
              </p>
            </div>
            <button
              onClick={load}
              disabled={busy}
              style={{
                background: "transparent",
                color: INK,
                border: `1px solid ${EDGE}`,
                borderRadius: 10,
                padding: "8px 14px",
                cursor: busy ? "default" : "pointer",
                fontSize: 14,
              }}
            >
              {busy ? "Reading the accounts…" : "Refresh"}
            </button>
          </div>

          {error && (
            <p style={{ color: RED, marginTop: 18 }}>{error}</p>
          )}

          {overview && (
            <p style={{ color: MUTED, fontSize: 14, marginTop: 16 }}>
              {overview.summary}. Read {when(overview.generatedAt)}.
            </p>
          )}

          {/* ------------------------------------------------ morning list */}
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
              gap: 14,
              marginTop: 18,
            }}
          >
            <Panel title="What sold" badge={morning ? `${morning.sold.length} in the last day` : ""}>
              {!morning || !morning.sold.length ? (
                <Empty>Nothing sold in the last day.</Empty>
              ) : (
                morning.sold.slice(0, 8).map((order) => (
                  <div key={order.id} style={{ borderTop: "1px solid #18222f", padding: "8px 0" }}>
                    <div style={{ fontSize: 14 }}>{order.itemTitle}</div>
                    <div style={{ fontSize: 12, color: MUTED }}>
                      {order.source} · {order.buyer || "buyer"} · {money(order.total, order.currency)} · {when(order.placedAt)}
                    </div>
                  </div>
                ))
              )}
            </Panel>

            <Panel title="What to ship" badge={morning ? `${morning.toShip.length} waiting` : ""}>
              {!morning || !morning.toShip.length ? (
                <Empty>Nothing is waiting to go out.</Empty>
              ) : (
                morning.toShip.slice(0, 8).map((order) => (
                  <div key={order.id} style={{ borderTop: "1px solid #18222f", padding: "8px 0" }}>
                    <div style={{ fontSize: 14 }}>{order.itemTitle}</div>
                    <div style={{ fontSize: 12, color: MUTED }}>
                      {order.source} · {order.buyer || "buyer"}
                      {order.shipBy ? ` · ship by ${order.shipBy.slice(0, 10)}` : ""}
                      {order.trackingNumber ? ` · ${order.trackingNumber}` : ""}
                    </div>
                  </div>
                ))
              )}
            </Panel>

            <Panel title="Messages waiting" badge={morning ? `${morning.messagesWaiting.length}` : ""}>
              {!morning || !morning.messagesWaiting.length ? (
                <Empty>No buyer is waiting for a reply.</Empty>
              ) : (
                morning.messagesWaiting.slice(0, 8).map((message) => (
                  <div key={message.id} style={{ borderTop: "1px solid #18222f", padding: "8px 0" }}>
                    <div style={{ fontSize: 14 }}>{message.subject}</div>
                    <div style={{ fontSize: 12, color: MUTED }}>
                      {message.source} · {message.from} · {when(message.receivedAt)}
                    </div>
                  </div>
                ))
              )}
            </Panel>

            <Panel title="Low on stock" badge={morning ? `${morning.lowStock.length}` : ""} tone={morning && morning.lowStock.length ? AMBER : undefined}>
              {!morning || !morning.lowStock.length ? (
                <Empty>Nothing is running out.</Empty>
              ) : (
                morning.lowStock.slice(0, 8).map((item) => (
                  <div key={`${item.source}-${item.sku}`} style={{ borderTop: "1px solid #18222f", padding: "8px 0" }}>
                    <div style={{ fontSize: 14 }}>{item.title}</div>
                    <div style={{ fontSize: 12, color: MUTED }}>
                      {item.quantity} left · {item.sku} · alert at {item.threshold}
                    </div>
                  </div>
                ))
              )}
            </Panel>

            <Panel title="Promises due" badge={promises.length ? `${openPromiseCount} open` : ""} tone={promises.length ? AMBER : undefined}>
              {!promises.length ? (
                <Empty>Nothing promised yet. Approve a reply and it is noted here.</Empty>
              ) : (
                promises.slice(0, 8).map((reminder) => (
                  <div key={reminder.promise.id} style={{ borderTop: "1px solid #18222f", padding: "8px 0" }}>
                    <div style={{ fontSize: 14 }}>{reminder.promise.description}</div>
                    <div style={{ fontSize: 12, color: MUTED }}>
                      {reminder.promise.buyer || "buyer"} · {reminder.state.replace("_", " ")}
                      {reminder.daysLeft != null ? ` · ${reminder.daysLeft} day(s)` : ""}
                    </div>
                  </div>
                ))
              )}
            </Panel>
          </div>

          {/* ---------------------------------------------------- accounts */}
          <div style={{ marginTop: 18 }}>
            <Panel title="Accounts">
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 12 }}>
                {connections.map((connection) => (
                  <div key={connection.source} style={{ borderTop: "1px solid #18222f", paddingTop: 10 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                      <span style={{ fontSize: 14 }}>{connection.label}</span>
                      <span style={{ fontSize: 12, color: STATE_COLOUR[connection.state] || MUTED }}>
                        ● {stateLabel(connection.state)}
                      </span>
                    </div>
                    <p style={{ fontSize: 12, color: MUTED, margin: "6px 0 0" }}>{connection.detail}</p>
                  </div>
                ))}
              </div>
            </Panel>
          </div>

          {/* ---------------------------------------------------- messages */}
          <div style={{ marginTop: 18 }}>
            <Panel title="Buyer messages" badge={`${messages.length} read`}>
              {!messages.length ? (
                <Empty>No messages to show. Connect an account above.</Empty>
              ) : (
                messages.map((message) => (
                  <div key={message.id} style={{ borderTop: "1px solid #18222f", padding: "12px 0" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                      <div style={{ fontSize: 14 }}>
                        {message.subject}
                        {message.unread ? <span style={{ color: AMBER }}> ● new</span> : null}
                      </div>
                      <div style={{ fontSize: 12, color: MUTED }}>
                        {message.source} · {message.from} · {when(message.receivedAt)}
                      </div>
                    </div>
                    <p style={{ fontSize: 13, color: "#c9d2e0", margin: "8px 0", whiteSpace: "pre-wrap" }}>{message.bodyPreview}</p>

                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                      <button
                        onClick={() => writeReply(message.id)}
                        disabled={working === message.id}
                        style={{
                          background: "transparent",
                          color: INK,
                          border: `1px solid ${EDGE}`,
                          borderRadius: 9,
                          padding: "6px 12px",
                          cursor: working === message.id ? "default" : "pointer",
                          fontSize: 13,
                        }}
                      >
                        {working === message.id ? "Writing…" : "Write a reply"}
                      </button>
                      {message.draft && (
                        <span style={{ fontSize: 12, color: MUTED }}>
                          Draft ready ({message.draft.provider}) — {message.draft.status}
                        </span>
                      )}
                    </div>

                    {openDraft && openDraft.messageId === message.id && (
                      <div style={{ marginTop: 12, border: `1px solid ${EDGE}`, borderRadius: 10, padding: 12 }}>
                        <label style={{ fontSize: 12, color: MUTED }} htmlFor={`draft-${message.id}`}>
                          Reply — change the words if you like
                        </label>
                        <textarea
                          id={`draft-${message.id}`}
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
                        {draftNote && (
                          <p style={{ fontSize: 12, color: AMBER, margin: "8px 0 0" }}>{draftNote}</p>
                        )}
                        <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
                          <button
                            onClick={() => decide("approve", openDraft)}
                            disabled={!!working}
                            style={{
                              background: "transparent",
                              color: INK,
                              border: `1px solid ${EDGE}`,
                              borderRadius: 9,
                              padding: "7px 13px",
                              cursor: working ? "default" : "pointer",
                              fontSize: 13,
                            }}
                          >
                            Approve it
                          </button>
                          <button
                            onClick={() => decide("send", openDraft)}
                            disabled={!!working || openDraft.status !== "approved"}
                            title={openDraft.status !== "approved" ? "Approve it first" : "Send this reply"}
                            style={{
                              background: GREEN,
                              color: "#0c121c",
                              border: "none",
                              borderRadius: 9,
                              padding: "7px 13px",
                              cursor: working || openDraft.status !== "approved" ? "default" : "pointer",
                              fontSize: 13,
                              fontWeight: 600,
                              opacity: openDraft.status !== "approved" ? 0.5 : 1,
                            }}
                          >
                            OK, send it
                          </button>
                          <button
                            onClick={() => decide("discard", openDraft)}
                            disabled={!!working}
                            style={{
                              background: "transparent",
                              color: RED,
                              border: `1px solid ${EDGE}`,
                              borderRadius: 9,
                              padding: "7px 13px",
                              cursor: working ? "default" : "pointer",
                              fontSize: 13,
                            }}
                          >
                            Throw away
                          </button>
                        </div>
                        <p style={{ fontSize: 12, color: MUTED, margin: "8px 0 0" }}>
                          Nothing is sent until you press OK. Approving teaches the assistant your words.
                        </p>
                      </div>
                    )}
                  </div>
                ))
              )}
            </Panel>
          </div>

          {/* -------------------------------------------------- promises */}
          <div style={{ marginTop: 18 }}>
            <Panel title="What I promised" badge={promises.length ? `${openPromiseCount} open` : ""}>
              {!promises.length ? (
                <Empty>Nothing here yet.</Empty>
              ) : (
                promises.map((reminder) => (
                  <div
                    key={reminder.promise.id}
                    style={{ borderTop: "1px solid #18222f", padding: "8px 0", display: "flex", justifyContent: "space-between", gap: 10 }}
                  >
                    <div>
                      <div style={{ fontSize: 14 }}>{reminder.promise.description}</div>
                      <div style={{ fontSize: 12, color: MUTED }}>
                        {reminder.promise.buyer || "buyer"} · {reminder.state.replace("_", " ")}
                        {reminder.promise.dueDate ? ` · ${reminder.promise.dueDate.slice(0, 10)}` : ""}
                      </div>
                    </div>
                    <button
                      onClick={() => markPromise(reminder.promise.id, reminder.promise.status === "open" ? "done" : "reopen")}
                      disabled={working === reminder.promise.id}
                      style={{
                        background: "transparent",
                        color: MUTED,
                        border: `1px solid ${EDGE}`,
                        borderRadius: 9,
                        padding: "5px 11px",
                        cursor: "pointer",
                        fontSize: 12,
                        height: "fit-content",
                      }}
                    >
                      {reminder.promise.status === "open" ? "Done" : "Reopen"}
                    </button>
                  </div>
                ))
              )}
            </Panel>
          </div>

          {/* ------------------------------------------------------ voice */}
          <div style={{ marginTop: 18 }}>
            <Panel title="How the assistant writes">
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 12 }}>
                <div>
                  <div style={{ fontSize: 12, color: MUTED }}>Learned from</div>
                  <div style={{ fontSize: 14 }}>{voice ? `${voice.sampleCount} approved replies` : "No approved replies yet"}</div>
                </div>
                <div>
                  <div style={{ fontSize: 12, color: MUTED }}>Usually starts with</div>
                  <div style={{ fontSize: 14 }}>{voice && voice.greeting ? voice.greeting : "—"}</div>
                </div>
                <div>
                  <div style={{ fontSize: 12, color: MUTED }}>Usually ends with</div>
                  <div style={{ fontSize: 14 }}>{voice && voice.signOff ? voice.signOff : "—"}</div>
                </div>
                <div>
                  <div style={{ fontSize: 12, color: MUTED }}>Average length</div>
                  <div style={{ fontSize: 14 }}>{voice ? `${voice.avgWords} words` : "—"}</div>
                </div>
              </div>
              <div style={{ marginTop: 14, borderTop: "1px solid #18222f", paddingTop: 10 }}>
                <div style={{ fontSize: 12, color: MUTED, marginBottom: 6 }}>AI used, in order (free first)</div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  {ai.map((entry) => (
                    <span
                      key={entry.provider}
                      style={{
                        fontSize: 12,
                        border: `1px solid ${EDGE}`,
                        borderRadius: 999,
                        padding: "3px 10px",
                        color: entry.ready === false ? RED : entry.ready === null ? AMBER : MUTED,
                      }}
                    >
                      {entry.order}. {entry.label}
                      {entry.ready === false ? " — no key" : entry.ready === null ? " — checked when used" : ""}
                    </span>
                  ))}
                </div>
              </div>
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
