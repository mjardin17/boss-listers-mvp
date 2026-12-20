import { useEffect, useState } from "react";
import { authedFetch, requireSession } from "../lib/clientAuth";

const styles = { page: { maxWidth: 900, margin: "0 auto", padding: "28px 18px 60px" }, card: { border: "1px solid #d9dce5", borderRadius: 16, padding: 18, margin: "14px 0", background: "var(--card, #fff)" }, field: { width: "100%", padding: 12, borderRadius: 10, border: "1px solid #ccd1dc", margin: "8px 0" }, button: { padding: "10px 14px", border: 0, borderRadius: 10, margin: "5px 7px 5px 0", cursor: "pointer" } };
export default function BuddyMemory() {
  const [data, setData] = useState({ memories: [], lessons: [], skills: [] });
  const [text, setText] = useState("");
  const [kind, setKind] = useState("fact");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  async function refresh() {
    if (!requireSession()) return;
    const res = await authedFetch("/api/buddy/memory");
    const body = await res.json();
    if (!res.ok || !body.ok) throw new Error(body.error || "Memory could not be loaded.");
    setData(body);
  }
  useEffect(() => { refresh().catch((error) => setNote(error.message)); }, []);
  async function send(action, extra = {}) {
    setBusy(true); setNote("");
    try {
      const res = await authedFetch("/api/buddy/memory", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ...extra }) });
      const body = await res.json();
      if (!res.ok || !body.ok) throw new Error(body.error || "That memory change did not save.");
      setNote(action === "review-skills" ? (body.skipped ? body.reason : `${body.proposals.length} skill upgrade proposal(s) are ready for your review.`) : "Saved.");
      if (action.startsWith("remember-")) setText("");
      await refresh();
    } catch (error) { setNote(error.message); } finally { setBusy(false); }
  }
  async function edit(item) {
    const value = window.prompt("Edit this remembered fact or lesson:", item.content);
    if (value === null || !value.trim() || value === item.content) return;
    setBusy(true);
    try {
      const res = await authedFetch("/api/buddy/memory", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "edit", id: item.id, text: value }) });
      const body = await res.json(); if (!res.ok || !body.ok) throw new Error(body.error || "Could not edit it.");
      await refresh(); setNote("Updated Buddy's memory and existing lesson ledger.");
    } catch (error) { setNote(error.message); } finally { setBusy(false); }
  }
  async function remove(id) {
    if (!window.confirm("Delete this from Buddy's memory?")) return;
    setBusy(true);
    try {
      const res = await authedFetch("/api/buddy/memory", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) });
      const body = await res.json(); if (!res.ok || !body.ok) throw new Error(body.error || "Could not delete it.");
      await refresh(); setNote("Removed from Buddy's memory.");
    } catch (error) { setNote(error.message); } finally { setBusy(false); }
  }
  return <main className="app-shell" style={styles.page}>
    <p><a href="/buddy-live">← Buddy Live</a></p>
    <h1>Buddy’s Memory</h1>
    <p>Facts and results are saved privately for your account. Memory search uses local Ollama embeddings; missing <code>nomic-embed-text</code> is downloaded automatically. Passwords, codes, payment details and secret keys are rejected.</p>
    <section style={styles.card}>
      <h2>Teach Buddy</h2>
      <select style={styles.field} value={kind} onChange={(event) => setKind(event.target.value)}><option value="fact">A fact about Josh, the shop, accounts, or preferences</option><option value="rule">A rule or correction (uses the existing Buddy lessons ledger)</option></select>
      <textarea style={styles.field} rows={3} value={text} onChange={(event) => setText(event.target.value)} placeholder="For example: I prefer conservative prices that leave at least a 20% margin." />
      <button style={styles.button} disabled={busy || !text.trim()} onClick={() => send(kind === "fact" ? "remember-fact" : "remember-rule", { text, kind: "rule" })}>Remember this</button>
      <button style={styles.button} disabled={busy} onClick={() => send("review-skills")}>Review skill improvements</button>
    </section>
    {note && <p role="status">{note}</p>}
    <section style={styles.card}><h2>Skill improvements for approval</h2>
      {data.memories.filter((item) => item.kind === "proposal" && item.metadata?.status === "pending" && item.metadata?.skillId).map((item) => <article key={item.id} style={{ borderTop: "1px solid #e2e4e9", padding: "12px 0" }}><strong>{item.content}</strong><p>Proposed task: {item.metadata.proposedTask}</p><button style={styles.button} disabled={busy} onClick={() => send("approve-upgrade", { id: item.id })}>Approve</button><button style={styles.button} disabled={busy} onClick={() => send("reject-upgrade", { id: item.id })}>Reject</button></article>)}
      {!data.memories.some((item) => item.kind === "proposal" && item.metadata?.status === "pending" && item.metadata?.skillId) && <p>No upgrades are waiting for approval.</p>}
    </section>
    <section style={styles.card}><h2>Saved skills and run history</h2>{data.skills.map((skill) => <article key={skill.id} style={{ borderTop: "1px solid #e2e4e9", padding: "12px 0" }}><strong>{skill.title}</strong><p>{skill.runs} runs · {skill.successes} successful · {skill.failures} failed</p>{skill.runHistory?.slice(-3).map((run, index) => <small key={index} style={{ display: "block" }}>{run.at}: {run.status} — {run.result}</small>)}</article>)}{!data.skills.length && <p>No saved skills yet.</p>}</section>
    <section style={styles.card}><h2>What Buddy remembers</h2>{data.memories.filter((item) => item.kind !== "proposal" || (item.metadata?.status === "pending" && item.metadata?.skillId)).map((item) => <article key={item.id} style={{ borderTop: "1px solid #e2e4e9", padding: "12px 0" }}><small>{item.kind} · {new Date(item.created_at).toLocaleString()}</small><p>{item.content}</p>{["fact", "rule"].includes(item.kind) && <button style={styles.button} disabled={busy} onClick={() => edit(item)}>Edit</button>}<button style={styles.button} disabled={busy} onClick={() => remove(item.id)}>Delete</button></article>)}{!data.memories.length && <p>No memories saved yet.</p>}</section>
    <section style={styles.card}><h2>Buddy lessons</h2>{data.lessons.map((lesson, index) => <article key={`${lesson.at}-${index}`} style={{ borderTop: "1px solid #e2e4e9", padding: "12px 0" }}><small>{lesson.kind} · {lesson.at}</small><p>{lesson.text}</p></article>)}{!data.lessons.length && <p>No rules in the existing lesson ledger yet.</p>}</section>
  </main>;
}
