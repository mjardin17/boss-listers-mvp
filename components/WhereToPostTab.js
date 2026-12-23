// components/WhereToPostTab.js
// "Where to post" — per-product destination recommender + live Group Finder.
// RULES: this tab only recommends and prepares. It never posts, never joins,
// never logs in. Every posting target shows its rule, its cadence wait date
// and a Post-here checklist (copy-ready caption, video link, hashtags, an
// Open button); Joshua posts it himself and taps "I posted it", then enters
// the real result. New users open on "start here: join these 3" — he has
// joined nothing yet, and nothing here implies otherwise.

import { useCallback, useEffect, useState } from "react";
import { authedFetch } from "../lib/clientAuth";

const PLATFORM_COLORS = {
  facebook: "#1877F2",
  reddit: "#FF4500",
  tiktok: "#111111",
  instagram: "#E4405F",
  youtube: "#FF0000",
  pinterest: "#E60023",
  whatnot: "#7B2FF7",
  discord: "#5865F2",
  other: "#6B7280",
};

const LABEL_CHIP = {
  "selling allowed": { bg: "#DCFCE7", fg: "#166534" },
  "sale thread only": { bg: "#FEF3C7", fg: "#92400E" },
  "selling not allowed": { bg: "#FEE2E2", fg: "#991B1B" },
  "check the group rules first": { bg: "#E0E7FF", fg: "#3730A3" },
};

const BADGE_CHIP = {
  worked_well: { bg: "#16A34A", fg: "#fff", text: "worked well" },
  did_nothing: { bg: "#6B7280", fg: "#fff", text: "did nothing" },
};

const TYPES = [
  ["pokemon_card", "Pokemon card"],
  ["sports_card", "Sports card"],
  ["hot_wheels", "Hot Wheels"],
  ["action_figure", "Action figure"],
  ["comic", "Comic"],
  ["book", "Book"],
  ["other", "Other"],
];

const s = {
  wrap: { maxWidth: 760, margin: "0 auto", padding: "8px 12px 48px", fontFamily: "inherit" },
  tabs: { display: "flex", gap: 6, flexWrap: "wrap", margin: "8px 0 14px" },
  tab: (on) => ({
    padding: "10px 14px", minHeight: 44, borderRadius: 10, border: on ? "2px solid #2563EB" : "1px solid #D1D5DB",
    background: on ? "#EFF6FF" : "#fff", fontWeight: on ? 700 : 500, fontSize: 14, cursor: "pointer",
  }),
  card: { background: "#fff", border: "1px solid #E5E7EB", borderRadius: 12, padding: 14, marginBottom: 10 },
  row: { display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" },
  btn: (bg = "#2563EB") => ({
    background: bg, color: "#fff", border: "none", borderRadius: 10, padding: "11px 16px",
    minHeight: 44, fontSize: 15, fontWeight: 600, cursor: "pointer",
  }),
  btnQuiet: {
    background: "#F3F4F6", color: "#111827", border: "1px solid #D1D5DB", borderRadius: 10,
    padding: "11px 16px", minHeight: 44, fontSize: 15, fontWeight: 600, cursor: "pointer",
  },
  input: {
    width: "100%", padding: "11px 12px", minHeight: 44, border: "1px solid #D1D5DB",
    borderRadius: 10, fontSize: 15, boxSizing: "border-box",
  },
  label: { fontSize: 13, fontWeight: 600, color: "#374151", display: "block", margin: "10px 0 4px" },
  muted: { fontSize: 13, color: "#6B7280", margin: "4px 0" },
  why: { fontSize: 14, color: "#374151", margin: "6px 0" },
  rules: { fontSize: 13, color: "#4B5563", background: "#F9FAFB", border: "1px solid #EEF0F2", borderRadius: 8, padding: "8px 10px", margin: "6px 0" },
  chip: (bg, fg) => ({
    display: "inline-block", background: bg, color: fg, borderRadius: 999, padding: "3px 10px",
    fontSize: 12, fontWeight: 700, marginRight: 6, whiteSpace: "nowrap",
  }),
  sectionH: { fontSize: 17, fontWeight: 800, margin: "18px 0 8px" },
  caption: {
    width: "100%", boxSizing: "border-box", fontSize: 14, borderRadius: 10, border: "1px solid #D1D5DB",
    padding: 10, minHeight: 90, background: "#FCFCFD", resize: "vertical", fontFamily: "inherit",
  },
  warn: { background: "#FFF7ED", border: "1px solid #FDBA74", color: "#9A3412", borderRadius: 10, padding: "10px 12px", fontSize: 13, margin: "8px 0" },
  info: { background: "#EFF6FF", border: "1px solid #93C5FD", color: "#1E40AF", borderRadius: 10, padding: "10px 12px", fontSize: 13, margin: "8px 0" },
  err: { background: "#FEE2E2", border: "1px solid #FCA5A5", color: "#991B1B", borderRadius: 10, padding: "10px 12px", fontSize: 13, margin: "8px 0" },
  step: { display: "flex", gap: 8, alignItems: "flex-start", fontSize: 14, padding: "6px 0" },
  evidence: { fontSize: 12.5, color: "#4B5563", margin: "2px 0" },
};

async function api(path, body) {
  const res = await authedFetch(path, body
    ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
    : undefined);
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) throw new Error(data.error || `${path} failed`);
  return data;
}

function Chip({ bg, fg, children }) {
  return <span style={s.chip(bg, fg)}>{children}</span>;
}

export default function WhereToPostTab({ item: itemProp, commercial = "" }) {
  const [tab, setTab] = useState("start");
  const [registry, setRegistry] = useState(null);
  const [item, setItem] = useState({ type: itemProp?.type || "pokemon_card", title: itemProp?.title || "", brand: "", keywords: [] });
  const [rec, setRec] = useState(null);
  const [finder, setFinder] = useState(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [expanded, setExpanded] = useState({}); // destination id -> checklist open
  const [warmDone, setWarmDone] = useState({}); // "destId:stepId" -> bool
  const [resultFor, setResultFor] = useState(""); // destination id waiting for a result
  const [resultForm, setResultForm] = useState({ views: "", saves: "", messages: "", sale: false, note: "" });
  const [checked, setChecked] = useState({}); // destination id -> ticked off
  const [addForm, setAddForm] = useState({ name: "", url: "", rules_note: "", platform: "facebook", product_types: [] });

  const loadRegistry = useCallback(async () => {
    const data = await api("/api/where-to-post/registry");
    setRegistry(data);
    return data;
  }, []);

  const loadRec = useCallback(async (it) => {
    const data = await api("/api/where-to-post/recommend", { item: it });
    setRec(data.recommendations);
    return data.recommendations;
  }, []);

  const runFinder = useCallback(async (it, refresh = false) => {
    setBusy("finder");
    setError("");
    try {
      const data = await api("/api/where-to-post/find", { item: it, refresh });
      setFinder(data);
      return data;
    } catch (err) {
      setError(err.message);
      return null;
    } finally {
      setBusy("");
    }
  }, []);

  // Initial load: registry + recommendations; finder auto-runs once per type
  // (server caches it 7 days, so this is cheap after the first search).
  // Work is scheduled off the effect body so state updates never cascade
  // synchronously from an effect (react-hooks/set-state-in-effect).
  useEffect(() => {
    const t = setTimeout(() => {
      loadRegistry().catch((err) => setError(err.message));
    }, 0);
    return () => clearTimeout(t);
  }, [loadRegistry]);

  useEffect(() => {
    const t = setTimeout(() => {
      loadRec(item).catch((err) => setError(err.message));
    }, 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.type]);

  useEffect(() => {
    if (!registry && !rec) return undefined;
    if (finder || tab !== "finder" || busy) return undefined;
    const t = setTimeout(() => {
      runFinder(item).catch(() => {});
    }, 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, registry, rec]);

  const destinations = registry?.destinations || [];

  async function refreshAll(it = item) {
    await Promise.all([loadRegistry(), loadRec(it)]);
  }

  // "I joined" on a finder/registry destination: registry rows join directly;
  // finder-only rows are saved first (two fields + rules he can edit later).
  async function joinDestination(cand) {
    setBusy(`join:${cand.id}`);
    setError("");
    setNotice("");
    try {
      let id = cand.registryId || null;
      if (!id) {
        const existing = destinations.find((d) => d.url && cand.url && d.url.replace(/\/+$/, "") === cand.url.replace(/\/+$/, ""));
        if (existing) id = existing.id;
      }
      if (!id) {
        const added = await api("/api/where-to-post/registry", {
          action: "add",
          name: cand.name,
          url: cand.url,
          platform: cand.platform || "other",
          product_types: [item.type],
          rules_note: cand.rulesSentence || "",
          audience_note: cand.why || "",
        });
        id = added.destination.id;
      }
      await api("/api/where-to-post/registry", { action: "join", id });
      setNotice(`Joined tap saved for ${cand.name}. Warm up first, then it becomes a post target.`);
      await refreshAll();
      if (tab === "start") setTab("targets");
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy("");
    }
  }

  async function markPosted(id) {
    setBusy(`posted:${id}`);
    setError("");
    try {
      await api("/api/where-to-post/registry", { action: "posted", id, productType: item.type });
      setResultFor(id);
      setNotice("");
      await refreshAll();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy("");
    }
  }

  async function saveResult(id) {
    setBusy(`result:${id}`);
    setError("");
    try {
      const num = (v) => (v === "" ? null : Number(v));
      await api("/api/where-to-post/registry", {
        action: "result",
        id,
        result: {
          product_type: item.type,
          views: num(resultForm.views),
          saves: num(resultForm.saves),
          messages: num(resultForm.messages),
          sale: resultForm.sale,
          note: resultForm.note,
        },
      });
      setResultFor("");
      setResultForm({ views: "", saves: "", messages: "", sale: false, note: "" });
      setNotice("Result saved. Badges now use only this real data.");
      await refreshAll();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy("");
    }
  }

  async function addDestination() {
    setBusy("add");
    setError("");
    try {
      await api("/api/where-to-post/registry", { action: "add", ...addForm, product_types: addForm.product_types.length ? addForm.product_types : [item.type] });
      setAddForm({ name: "", url: "", rules_note: "", platform: addForm.platform, product_types: [] });
      setNotice("Destination added (joined = false until you tap “I joined”).");
      await refreshAll();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy("");
    }
  }

  function copyText(text) {
    if (navigator?.clipboard?.writeText) navigator.clipboard.writeText(text).then(() => setNotice("Caption copied. Change it a little before the next group."));
  }

  const startHere = rec?.startHere || [];
  const joinFirst = rec?.mode === "join_first";

  const finderPlatforms = finder?.platforms || [];

  const targets = rec?.platforms || [];
  const history = registry?.history || [];

  return (
    <div style={s.wrap}>
      <h2 style={{ fontSize: 20, fontWeight: 800, margin: "6px 0 2px" }}>Where to post</h2>
      <p style={s.muted}>
        Recommendations only — nothing posts, joins or logs in by itself. You do every tap.
        {commercial ? <> Preparing for commercial <strong>{commercial}</strong>.</> : null}
      </p>

      {error ? <div style={s.err} role="alert">{error}</div> : null}
      {notice ? <div style={s.info} role="status">{notice}</div> : null}

      {/* --- item picker --- */}
      <div style={s.card}>
        <strong style={{ fontSize: 15 }}>What are you posting?</strong>
        <div style={{ ...s.row, marginTop: 8 }}>
          {TYPES.map(([id, label]) => (
            <button
              key={id}
              type="button"
              style={{
                ...s.btnQuiet,
                minHeight: 40,
                padding: "8px 12px",
                background: item.type === id ? "#2563EB" : "#F3F4F6",
                color: item.type === id ? "#fff" : "#111827",
                border: item.type === id ? "2px solid #1D4ED8" : "1px solid #D1D5DB",
              }}
              onClick={() => setItem((it) => ({ ...it, type: id }))}
            >
              {label}
            </button>
          ))}
        </div>
        <label style={s.label} htmlFor="wtp-title">Item title (optional — better matches)</label>
        <input
          id="wtp-title"
          style={s.input}
          value={item.title}
          placeholder="e.g. Charizard Base Set 4/130, Hot Wheels Red Baron, Dune hardcover"
          onChange={(e) => setItem((it) => ({ ...it, title: e.target.value }))}
        />
        <div style={{ ...s.row, marginTop: 10 }}>
          <button type="button" style={s.btn()} onClick={() => { loadRec(item).catch((e) => setError(e.message)); runFinder(item); }}>
            {busy === "finder" ? "Searching…" : "Find places for this item"}
          </button>
        </div>
      </div>

      {/* --- inner tabs --- */}
      <div style={s.tabs} role="tablist">
        <button type="button" role="tab" aria-selected={tab === "start"} style={s.tab(tab === "start")} onClick={() => setTab("start")}>Start here</button>
        <button type="button" role="tab" aria-selected={tab === "targets"} style={s.tab(tab === "targets")} onClick={() => setTab("targets")}>Post targets</button>
        <button type="button" role="tab" aria-selected={tab === "finder"} style={s.tab(tab === "finder")} onClick={() => setTab("finder")}>Group finder</button>
        <button type="button" role="tab" aria-selected={tab === "history"} style={s.tab(tab === "history")} onClick={() => setTab("history")}>History</button>
        <button type="button" role="tab" aria-selected={tab === "add"} style={s.tab(tab === "add")} onClick={() => setTab("add")}>Add</button>
      </div>

      {!registry ? <p style={s.muted}>Loading…</p> : null}

      {/* ============ START HERE (join-first) ============ */}
      {tab === "start" && registry ? (
        <div>
          {joinFirst ? (
            <div style={s.warn}>
              <strong>New here: you haven&apos;t joined any community yet.</strong> Start with these {startHere.length || "3"} — join yourself,
              follow the warm-up, then post. Your own TikTok, Instagram, YouTube, Pinterest and Whatnot show chat work right away (Post targets tab).
            </div>
          ) : (
            <div style={s.info}>You have joined destinations — new join suggestions below are extra options for this product type.</div>
          )}

          {startHere.length === 0 ? (
            <div style={s.card}>
              <p style={s.why}>No join suggestions yet for {rec?.productLabel || "this type"} — run the Group finder to search live communities.</p>
              <button type="button" style={s.btn()} onClick={() => { setTab("finder"); runFinder(item); }}>Open Group finder</button>
            </div>
          ) : null}

          {startHere.map((c) => {
            const openId = `start:${c.id}`;
            return (
              <div key={openId} style={s.card}>
                <div style={s.row}>
                  <Chip bg={PLATFORM_COLORS[c.platform] || "#6B7280"} fg="#fff">{c.platform}</Chip>
                  <strong style={{ fontSize: 15 }}>{c.name}</strong>
                  {c.label ? <Chip {...(LABEL_CHIP[c.label] || LABEL_CHIP["check the group rules first"])}>{c.label}</Chip> : null}
                </div>
                <p style={s.why}>{c.why}</p>
                <p style={s.rules}><strong>Rule:</strong> {c.rules}</p>

                <button type="button" style={s.btnQuiet} onClick={() => setExpanded((x) => ({ ...x, [openId]: !x[openId] }))}>
                  {expanded[openId] ? "Hide warm-up checklist" : "Warm-up checklist (do this before promoting)"}
                </button>
                {expanded[openId] ? (
                  <div style={{ marginTop: 8 }}>
                    {(c.warmup || []).map((step) => {
                      const key = `${c.id}:${step.id}`;
                      return (
                        <label key={step.id} style={s.step}>
                          <input
                            type="checkbox"
                            checked={Boolean(warmDone[key])}
                            onChange={() => setWarmDone((w) => ({ ...w, [key]: !w[key] }))}
                            style={{ marginTop: 3, width: 20, height: 20 }}
                          />
                          <span style={{ textDecoration: warmDone[key] ? "line-through" : "none" }}>
                            {step.text}
                            {step.earliestAt ? <> <em>(earliest: {String(step.earliestAt).slice(0, 10)})</em></> : null}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                ) : null}

                <div style={{ ...s.row, marginTop: 10 }}>
                  <a href={c.url} target="_blank" rel="noreferrer" style={{ ...s.btn("#16A34A"), textDecoration: "none", display: "inline-flex", alignItems: "center" }}>
                    Join (opens {c.platform})
                  </a>
                  <button
                    type="button"
                    style={s.btn("#2563EB")}
                    disabled={busy === `join:${c.id}`}
                    onClick={() => joinDestination(c)}
                  >
                    {busy === `join:${c.id}` ? "Saving…" : "I joined"}
                  </button>
                </div>
                <p style={s.muted}>You join yourself — BossListers never joins for you.</p>
              </div>
            );
          })}
        </div>
      ) : null}

      {/* ============ POST TARGETS ============ */}
      {tab === "targets" && registry ? (
        <div>
          {rec?.startHereNote ? <div style={s.warn}>{rec.startHereNote} <button type="button" style={{ ...s.btnQuiet, minHeight: 34, padding: "6px 10px", marginLeft: 6 }} onClick={() => setTab("start")}>Go to Start here</button></div> : null}

          {targets.length === 0 ? <p style={s.muted}>No post targets yet.</p> : null}

          {targets.map((bucket) => (
            <div key={bucket.platform}>
              <h3 style={s.sectionH}>
                <span style={{ color: PLATFORM_COLORS[bucket.platform] || "#111827" }}>●</span> {bucket.label}
              </h3>
              {bucket.entries.map((e) => {
                const open = Boolean(expanded[e.id]);
                const isBusy = busy === `join:${e.id}` || busy === `posted:${e.id}`;
                const waitMsg = e.cadence?.blocked ? e.cadence.message : null;
                const commercialUrl = commercial ? `/commercials/${commercial}` : "";
                return (
                  <div key={e.id} style={s.card}>
                    <div style={s.row}>
                      <input
                        type="checkbox"
                        checked={Boolean(checked[e.id])}
                        onChange={() => setChecked((c) => ({ ...c, [e.id]: !c[e.id] }))}
                        style={{ width: 22, height: 22 }}
                        aria-label={`Mark ${e.name} done for today`}
                      />
                      <strong style={{ fontSize: 15 }}>{e.name}</strong>
                      {e.badge ? <Chip {...BADGE_CHIP[e.badge]}>{BADGE_CHIP[e.badge].text}</Chip> : null}
                      {e.checkRulesFirst ? <Chip {...LABEL_CHIP["check the group rules first"]}>check the group rules first</Chip> : null}
                      {e.threadOnly ? <Chip {...LABEL_CHIP["sale thread only"]}>sale thread only</Chip> : null}
                    </div>
                    <p style={s.why}>{e.why}</p>
                    <p style={s.rules}><strong>Rule:</strong> {e.rulesSentence}</p>
                    {e.badgeEvidence ? <p style={s.evidence}>{e.badgeEvidence}</p> : null}
                    {waitMsg ? (
                      <div style={s.err}>{waitMsg} — cadence limit respected, do not post early.</div>
                    ) : (
                      <p style={s.muted}>Suggested slot: {e.suggestedAt ? new Date(e.suggestedAt).toLocaleString() : "—"} · caption variant {(e.captionVariant ?? 0) + 1} of 3 (write a slightly different one each time)</p>
                    )}

                    <button type="button" style={s.btnQuiet} onClick={() => setExpanded((x) => ({ ...x, [e.id]: !x }))}>
                      {open ? "Hide Post-here checklist" : "Post here (checklist)"}
                    </button>

                    {open ? (
                      <div style={{ marginTop: 10, border: "1px dashed #CBD5E1", borderRadius: 10, padding: 10 }}>
                        <strong style={{ fontSize: 14 }}>1. Copy-ready caption</strong>
                        <textarea style={s.caption} readOnly value={e.checklist?.caption || ""} rows={4} />
                        <div style={{ ...s.row, marginTop: 6 }}>
                          <button type="button" style={s.btnQuiet} onClick={() => copyText(e.checklist?.caption || "")}>Copy caption</button>
                          {e.checklist?.hashtags?.length ? <span style={s.muted}>Tags: {e.checklist.hashtags.join(" ")}</span> : null}
                        </div>

                        <strong style={{ fontSize: 14, display: "block", marginTop: 10 }}>2. Video</strong>
                        <p style={s.muted}>
                          {commercialUrl
                            ? <>Your commercial: <a href={commercialUrl} target="_blank" rel="noreferrer">{commercial}</a> — download it, upload it yourself in the app you open below.</>
                            : "Attach your commercial file or link when you open the destination — BossListers never uploads for you here."}
                        </p>

                        <strong style={{ fontSize: 14, display: "block", marginTop: 6 }}>3. Post it yourself</strong>
                        <div style={{ ...s.row, marginTop: 6 }}>
                          <a href={e.checklist?.openUrl || e.url} target="_blank" rel="noreferrer" style={{ ...s.btn("#16A34A"), textDecoration: "none", display: "inline-flex", alignItems: "center" }}>
                            Open {e.name}
                          </a>
                          <button type="button" style={s.btn("#2563EB")} disabled={isBusy || waitMsg} onClick={() => markPosted(e.id)}>
                            {isBusy ? "Saving…" : "I posted it"}
                          </button>
                        </div>
                        <p style={s.muted}>{e.checklist?.confirm}</p>

                        {resultFor === e.id ? (
                          <div style={{ marginTop: 8, background: "#F0FDF4", border: "1px solid #86EFAC", borderRadius: 10, padding: 10 }}>
                            <strong style={{ fontSize: 14 }}>What happened? (real numbers only)</strong>
                            <div style={{ ...s.row, marginTop: 6 }}>
                              <label style={{ flex: 1, minWidth: 90 }}>Views <input style={s.input} inputMode="numeric" value={resultForm.views} onChange={(ev) => setResultForm((f) => ({ ...f, views: ev.target.value }))} /></label>
                              <label style={{ flex: 1, minWidth: 90 }}>Saves <input style={s.input} inputMode="numeric" value={resultForm.saves} onChange={(ev) => setResultForm((f) => ({ ...f, saves: ev.target.value }))} /></label>
                              <label style={{ flex: 1, minWidth: 90 }}>Messages <input style={s.input} inputMode="numeric" value={resultForm.messages} onChange={(ev) => setResultForm((f) => ({ ...f, messages: ev.target.value }))} /></label>
                            </div>
                            <label style={{ ...s.step, marginTop: 6 }}>
                              <input type="checkbox" checked={resultForm.sale} onChange={(ev) => setResultForm((f) => ({ ...f, sale: ev.target.checked }))} style={{ width: 20, height: 20 }} />
                              It led to a sale
                            </label>
                            <input style={s.input} placeholder="Optional note" value={resultForm.note} onChange={(ev) => setResultForm((f) => ({ ...f, note: ev.target.value }))} />
                            <div style={{ ...s.row, marginTop: 8 }}>
                              <button type="button" style={s.btn("#16A34A")} disabled={busy === `result:${e.id}`} onClick={() => saveResult(e.id)}>
                                {busy === `result:${e.id}` ? "Saving…" : "Save result"}
                              </button>
                              <button type="button" style={s.btnQuiet} onClick={() => setResultFor("")}>Skip</button>
                            </div>
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                );
              })}

              {bucket.blockedHere?.length ? (
                <div style={s.card}>
                  <strong style={{ fontSize: 14, color: "#991B1B" }}>Not post targets here:</strong>
                  {bucket.blockedHere.map((b) => (
                    <p key={b.id} style={s.muted}>• {b.name} — {b.reason} <em>({b.rulesSentence})</em></p>
                  ))}
                </div>
              ) : null}
            </div>
          ))}

          {rec?.blockedTargets?.length ? (
            <div style={s.card}>
              <strong style={{ fontSize: 14, color: "#991B1B" }}>Rules forbid selling in:</strong>
              {rec.blockedTargets.map((b) => <p key={b.id} style={s.muted}>• {b.name} — {b.rulesSentence}</p>)}
            </div>
          ) : null}

          {rec?.ideas ? (
            <div style={s.card}>
              <strong style={{ fontSize: 15 }}>Ideas for this item</strong>
              <p style={s.why}>TikTok tags (unverified): {rec.ideas.tiktok?.hashtags?.join(" ") || "—"} — {rec.ideas.tiktok?.hashtagsLabel}</p>
              <p style={s.rules}>{rec.ideas.tiktok?.disclosure}</p>
              <p style={s.why}>YouTube channel group: <strong>{rec.ideas.youtube?.channelGroup}</strong> — {rec.ideas.youtube?.note}</p>
              <p style={s.why}>Pinterest boards: {rec.ideas.pinterest?.boards?.join(" · ")} — {rec.ideas.pinterest?.note}</p>
              <p style={s.why}>Instagram: {rec.ideas.instagram?.hashtags}</p>
              <p style={s.muted}>{rec.plan?.rule}</p>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* ============ GROUP FINDER ============ */}
      {tab === "finder" && registry ? (
        <div>
          <div style={s.card}>
            <div style={s.row}>
              <button type="button" style={s.btn()} disabled={busy === "finder"} onClick={() => runFinder(item, true)}>
                {busy === "finder" ? "Searching live…" : finder ? "Refresh (re-search now)" : "Search live for this item"}
              </button>
              {finder?.cached ? <span style={s.muted}>cached {finder.cachedAt ? new Date(finder.cachedAt).toLocaleString() : ""} · refresh re-searches</span> : null}
            </div>
            <p style={s.muted}>Query: “{finder?.query || "—"}” · cache 7 days per item type.</p>
            {finder?.terms ? <p style={s.evidence}>Terms checked {finder.terms.checkedAt} · search provider: {finder.terms.provider || "none configured"}</p> : null}
          </div>

          {finder ? (
            Object.entries(finder.sources || {}).map(([key, src]) => (
              <div key={key} style={{ ...s.card, borderColor: src.ok ? "#86EFAC" : "#FCA5A5" }}>
                <div style={s.row}>
                  <strong style={{ fontSize: 14 }}>{key}</strong>
                  <Chip bg={src.ok ? "#DCFCE7" : "#FEE2E2"} fg={src.ok ? "#166534" : "#991B1B"}>
                    {src.ok ? (src.curated ? "curated (unverified)" : "live") : src.disabled ? "stopped" : "error"}
                  </Chip>
                  {src.provider ? <span style={s.muted}>via {src.provider}</span> : null}
                </div>
                {src.reason ? <p style={s.muted}>{src.reason}</p> : null}
              </div>
            ))
          ) : null}

          {finderPlatforms.map((p) => (
            <div key={p.platform}>
              <h3 style={s.sectionH}>{p.label}</h3>
              {p.entries.length === 0 ? <p style={s.muted}>No results (source disabled or nothing found) — see the status above.</p> : null}
              {p.entries.map((e) => {
                const open = Boolean(expanded[`f:${e.id}`]);
                return (
                  <div key={e.id} style={s.card}>
                    <div style={s.row}>
                      <strong style={{ fontSize: 15 }}>{e.name}</strong>
                      <Chip bg="#EFF6FF" fg="#1D4ED8">score {e.score}</Chip>
                      {e.checkRulesFirst ? <Chip {...LABEL_CHIP["check the group rules first"]}>check the group rules first</Chip> : null}
                      {e.verification ? <span style={s.evidence}>{e.verification}</span> : null}
                    </div>
                    <p style={s.why}>{e.why}</p>
                    <p style={s.rules}><strong>Rule:</strong> {e.rulesSentence}</p>
                    <div>
                      {(e.evidence || []).map((ev, i) => (
                        <p key={i} style={s.evidence}>• {ev.label}: {ev.value} ({ev.points >= 0 ? "+" : ""}{ev.points})</p>
                      ))}
                    </div>
                    <div style={s.row}>
                      <a href={e.joinUrl || e.url} target="_blank" rel="noreferrer" style={{ ...s.btn("#16A34A"), textDecoration: "none", display: "inline-flex", alignItems: "center" }}>Join</a>
                      <button type="button" style={s.btn("#2563EB")} disabled={busy === `join:${e.id}`} onClick={() => joinDestination(e)}>
                        {busy === `join:${e.id}` ? "Saving…" : "I joined"}
                      </button>
                      <button type="button" style={s.btnQuiet} onClick={() => setExpanded((x) => ({ ...x, [`f:${e.id}`]: !x }))}>
                        {open ? "Hide warm-up" : "Warm-up steps"}
                      </button>
                    </div>
                    {open ? (
                      <div style={{ marginTop: 6 }}>
                        {(e.warmup || []).map((step) => (
                          <p key={step.id} style={s.step}>• {step.text}</p>
                        ))}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      ) : null}

      {/* ============ HISTORY ============ */}
      {tab === "history" && registry ? (
        <div>
          <div style={s.card}>
            <strong style={{ fontSize: 15 }}>Badges (real results only)</strong>
            {destinations.filter((d) => (d.results || []).length > 0).map((d) => {
              const worked = d.results.some((r) => r.sale === true || Number(r.sale) > 0 || Number(r.messages) > 0 || Number(r.saves) > 0 || Number(r.views) >= 100);
              const nothing = !worked && d.results.some((r) => (Number(r.views) || 0) === 0 && (Number(r.saves) || 0) === 0 && (Number(r.messages) || 0) === 0 && !r.sale);
              return (
                <p key={d.id} style={s.why}>
                  {d.name} — {worked ? <Chip {...BADGE_CHIP.worked_well}>worked well</Chip> : nothing ? <Chip {...BADGE_CHIP.did_nothing}>did nothing</Chip> : <span style={s.muted}>not enough data</span>}
                  <span style={s.muted}> {d.results.length} recorded result{d.results.length === 1 ? "" : "s"}</span>
                </p>
              );
            })}
            {destinations.every((d) => (d.results || []).length === 0) ? <p style={s.muted}>No results recorded yet — badges appear only after you save one.</p> : null}
          </div>

          <div style={s.card}>
            <strong style={{ fontSize: 15 }}>Activity</strong>
            {history.length === 0 ? <p style={s.muted}>Nothing yet.</p> : null}
            {history.slice().reverse().map((h, i) => (
              <p key={i} style={s.muted}>
                {new Date(h.at).toLocaleString()} — {h.type} {h.name || ""}{h.productType ? ` (${h.productType})` : ""}
                {h.result ? ` · views ${h.result.views ?? "?"} · saves ${h.result.saves ?? "?"} · messages ${h.result.messages ?? "?"} · sale ${h.result.sale ? "yes" : "no"}` : ""}
              </p>
            ))}
          </div>
        </div>
      ) : null}

      {/* ============ ADD ============ */}
      {tab === "add" && registry ? (
        <div style={s.card}>
          <strong style={{ fontSize: 15 }}>Add a destination</strong>
          <p style={s.muted}>Two fields are enough: name and link. Paste the group&apos;s rules if you have them — without them the rule shows “check the group rules first”. Starts as joined = false.</p>
          <label style={s.label} htmlFor="wtp-name">Name</label>
          <input id="wtp-name" style={s.input} value={addForm.name} placeholder="e.g. Comic Buy Sell Trade (Facebook)" onChange={(e) => setAddForm((f) => ({ ...f, name: e.target.value }))} />
          <label style={s.label} htmlFor="wtp-url">Link</label>
          <input id="wtp-url" style={s.input} value={addForm.url} placeholder="https://…" onChange={(e) => setAddForm((f) => ({ ...f, url: e.target.value }))} />
          <label style={s.label} htmlFor="wtp-platform">Platform</label>
          <select id="wtp-platform" style={s.input} value={addForm.platform} onChange={(e) => setAddForm((f) => ({ ...f, platform: e.target.value }))}>
            {["facebook", "reddit", "discord", "tiktok", "instagram", "youtube", "pinterest", "whatnot", "other"].map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
          <label style={s.label} htmlFor="wtp-rules">Rules (paste from the group)</label>
          <textarea id="wtp-rules" style={s.caption} rows={4} value={addForm.rules_note} placeholder="Paste the group rules / For Sale day / video permission here" onChange={(e) => setAddForm((f) => ({ ...f, rules_note: e.target.value }))} />
          <label style={s.label}>Product types</label>
          <div style={s.row}>
            {TYPES.map(([id, label]) => (
              <label key={id} style={{ fontSize: 13, display: "flex", gap: 4, alignItems: "center" }}>
                <input
                  type="checkbox"
                  checked={addForm.product_types.includes(id)}
                  onChange={() => setAddForm((f) => ({
                    ...f,
                    product_types: f.product_types.includes(id) ? f.product_types.filter((t) => t !== id) : [...f.product_types, id],
                  }))}
                />
                {label}
              </label>
            ))}
          </div>
          <div style={{ ...s.row, marginTop: 12 }}>
            <button type="button" style={s.btn()} disabled={!addForm.name || !addForm.url || busy === "add"} onClick={addDestination}>
              {busy === "add" ? "Adding…" : "Add destination"}
            </button>
          </div>

          <strong style={{ fontSize: 15, display: "block", marginTop: 18 }}>Your destinations ({destinations.length})</strong>
          {destinations.map((d) => (
            <p key={d.id} style={s.muted}>
              • [{d.platform}] {d.name} — {d.joined ? "joined" : "not joined yet"} · {d.allows_selling === "yes" ? "selling ok" : d.allows_selling === "no" ? "no selling" : "rules unknown"}
              <a href={d.url} target="_blank" rel="noreferrer" style={{ marginLeft: 6 }}>open</a>
            </p>
          ))}
        </div>
      ) : null}
    </div>
  );
}
