import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { authedFetch, requireSession } from "../lib/clientAuth";
import { formatCents } from "../lib/cardIntel/money";

const cardStyle = {
  padding: 16,
  borderRadius: 12,
  border: "1px solid var(--border, #2a3142)",
  background: "var(--surface, #181b24)",
  marginBottom: 14,
};

const inputStyle = {
  width: "100%",
  minHeight: 44,
  padding: "0 12px",
  borderRadius: 8,
  border: "1px solid var(--border, #2a3142)",
  background: "var(--surface-2, #1f2430)",
  color: "inherit",
  fontSize: 15,
};

const btnStyle = {
  minHeight: 44,
  padding: "0 14px",
  borderRadius: 10,
  border: "1px solid var(--border, #2a3142)",
  background: "var(--surface-2, #1f2430)",
  color: "inherit",
  fontWeight: 700,
  fontSize: 14,
  cursor: "pointer",
};

const primaryBtnStyle = {
  ...btnStyle,
  background: "#2563eb",
  borderColor: "#3b82f6",
  color: "#fff",
};

const navLinkStyle = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  minHeight: 44,
  padding: "0 12px",
  borderRadius: 8,
  border: "1px solid var(--border, #2a3142)",
  background: "var(--surface-2, #1f2430)",
  color: "inherit",
  fontWeight: 700,
  fontSize: 13,
  textDecoration: "none",
  whiteSpace: "nowrap",
};

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const value = String(reader.result || "");
      const base64 = value.includes(",") ? value.split(",")[1] : value;
      if (base64) resolve(base64);
      else reject(new Error("Could not read that photo."));
    };
    reader.onerror = () => reject(new Error("Could not read that photo."));
    reader.readAsDataURL(file);
  });
}

function MoveBadge({ label, move }) {
  if (!move || move.missing) {
    return (
      <span style={{ fontSize: 12, padding: "4px 8px", borderRadius: 6, background: "#1f2430", color: "#9aa3b5" }}>
        {label}: missing
      </span>
    );
  }
  const up = move.pct > 0;
  const color = up ? "#34d399" : move.pct < 0 ? "#f87171" : "#cbd5e1";
  return (
    <span style={{ fontSize: 12, padding: "4px 8px", borderRadius: 6, background: "#1f2430", color, fontWeight: 700 }}>
      {label}: {up ? "+" : ""}{move.pct}% ({up ? "+" : ""}${move.delta.toFixed(2)})
    </span>
  );
}

export default function CardBrainPage() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busyAction, setBusyAction] = useState("");

  // Watchlist form
  const [watchName, setWatchName] = useState("");
  const [watchSet, setWatchSet] = useState("");
  const [watchNumber, setWatchNumber] = useState("");

  // Archive days planner
  const [archiveDays, setArchiveDays] = useState("");
  const [archivePlan, setArchivePlan] = useState(null);

  // Grade hint photo check
  const [gradeHint, setGradeHint] = useState(null);
  const hintInputRef = useRef(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await authedFetch("/api/card-brain");
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !body.ok) throw new Error(body.error || "Could not load Card Brain.");
      setData(body);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (requireSession()) load();
  }, [load]);

  async function runAction(action, payload = {}, successText = "") {
    setBusyAction(action);
    setError("");
    setNotice("");
    try {
      const res = await authedFetch("/api/card-brain/actions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...payload }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || body.ok === false) throw new Error(body.error || body.message || "Action failed.");
      if (successText) setNotice(successText);
      return body;
    } catch (err) {
      setError(err.message);
      return null;
    } finally {
      setBusyAction("");
    }
  }

  async function undoCorrection(id) {
    setBusyAction(`undo-${id}`);
    setError("");
    try {
      const res = await authedFetch("/api/card-brain/corrections", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !body.ok) throw new Error(body.error || "Could not undo.");
      setNotice("Undid that correction.");
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyAction("");
    }
  }

  async function deleteCorrection(id) {
    setBusyAction(`del-${id}`);
    setError("");
    try {
      const res = await authedFetch(`/api/card-brain/corrections?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !body.ok) throw new Error(body.error || "Could not delete.");
      setNotice("Deleted that memory.");
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyAction("");
    }
  }

  async function handleAddWatchlist(e) {
    e.preventDefault();
    if (!watchName.trim()) return;
    const out = await runAction("add_watchlist", {
      name: watchName.trim(),
      setName: watchSet.trim() || null,
      cardNumber: watchNumber.trim() || null,
    }, "Added card to watch list.");
    if (out) {
      setWatchName("");
      setWatchSet("");
      setWatchNumber("");
      await load();
    }
  }

  async function handlePlanArchive(e) {
    e.preventDefault();
    if (!archiveDays.trim()) return;
    const out = await runAction("plan_archive_days", { dates: archiveDays.split(",").map((s) => s.trim()).filter(Boolean) });
    if (out) setArchivePlan(out);
  }

  async function handleGradeHintPhoto(file) {
    if (!file) return;
    try {
      const imageBase64 = await fileToBase64(file);
      const out = await runAction("grade_hint_photo", { imageBase64 }, "Photo check done (never predicts a grade).");
      if (out?.gradeHint) setGradeHint(out.gradeHint);
    } finally {
      if (hintInputRef.current) hintInputRef.current.value = "";
    }
  }

  const report = data?.reportCard;
  const pic = data?.pictureMemory;
  const conf = data?.confidence;

  return (
    <main style={{ maxWidth: 920, margin: "0 auto", padding: "16px 14px 48px" }}>
      <header style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 10, marginBottom: 14 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 24, letterSpacing: "0.02em" }}>CARD BRAIN</h1>
          <p style={{ margin: "4px 0 0", fontSize: 13, color: "var(--muted, #9aa3b5)" }}>
            Learns only from official card data, your own confirmed cards, and your own real sales. Nothing lists, posts, buys, or sets a price.
          </p>
        </div>
        <nav style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          <Link href="/cards" style={navLinkStyle}>CARD SCAN</Link>
          <Link href="/set-intelligence" style={navLinkStyle}>SET INTELLIGENCE</Link>
          <Link href="/buy-offer" style={navLinkStyle}>BUY OFFER</Link>
          <Link href="/card-vault" style={navLinkStyle}>VAULT</Link>
        </nav>
      </header>

      {data?.migrationRequired && (
        <div role="status" style={{ ...cardStyle, borderColor: "#f59e0b", background: "#2a2110" }}>
          <strong style={{ color: "#fcd34d" }}>Database tables not set up yet</strong>
          <p style={{ margin: "6px 0 0", fontSize: 13 }}>
            {data.migrationMessage} Saving privately on this PC for your account until you apply <code>{data.migrationFile}</code>.
          </p>
        </div>
      )}

      {error && (
        <div role="alert" style={{ ...cardStyle, borderColor: "#f87171", background: "#35191d" }}>
          {error}
        </div>
      )}
      {notice && (
        <div role="status" style={{ ...cardStyle, borderColor: "#34d399", background: "#123024" }}>
          {notice}
        </div>
      )}

      {loading && !data ? (
        <div style={cardStyle}>Loading Card Brain...</div>
      ) : null}

      {report && (
        <>
          {/* 1. REPORT CARD */}
          <section style={cardStyle} aria-labelledby="report-card-heading">
            <h2 id="report-card-heading" style={{ margin: "0 0 12px", fontSize: 18 }}>Report Card</h2>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10, marginBottom: 14 }}>
              <div style={{ padding: 12, borderRadius: 10, background: "var(--surface-2, #1f2430)" }}>
                <div style={{ fontSize: 12, color: "var(--muted, #9aa3b5)" }}>Cards known</div>
                <div style={{ fontSize: 22, fontWeight: 800, marginTop: 4 }}>
                  {report.pictureMemorySetup ? report.cardsKnown.toLocaleString() : "0"}
                </div>
                <div style={{ fontSize: 12, color: report.pictureMemorySetup ? "#34d399" : "#fcd34d", marginTop: 2 }}>
                  {report.pictureMemoryMessage}
                </div>
              </div>
              <div style={{ padding: 12, borderRadius: 10, background: "var(--surface-2, #1f2430)" }}>
                <div style={{ fontSize: 12, color: "var(--muted, #9aa3b5)" }}>Checked by you</div>
                <div style={{ fontSize: 22, fontWeight: 800, marginTop: 4 }}>{report.cardsCheckedByOwner}</div>
                <div style={{ fontSize: 12, color: "var(--muted, #9aa3b5)", marginTop: 2 }}>
                  {report.evalHoldoutCount} held out for private testing
                </div>
              </div>
              <div style={{ padding: 12, borderRadius: 10, background: "var(--surface-2, #1f2430)" }}>
                <div style={{ fontSize: 12, color: "var(--muted, #9aa3b5)" }}>Right this month</div>
                <div style={{ fontSize: 18, fontWeight: 800, marginTop: 4 }}>{report.thisMonth.label}</div>
                <div style={{ fontSize: 12, color: "var(--muted, #9aa3b5)", marginTop: 2 }}>{report.thisMonth.exactLabel}</div>
              </div>
              <div style={{ padding: 12, borderRadius: 10, background: "var(--surface-2, #1f2430)" }}>
                <div style={{ fontSize: 12, color: "var(--muted, #9aa3b5)" }}>Right last month</div>
                <div style={{ fontSize: 18, fontWeight: 800, marginTop: 4 }}>{report.lastMonth.label}</div>
                <div style={{ fontSize: 12, color: "var(--muted, #9aa3b5)", marginTop: 2 }}>{report.lastMonth.exactLabel}</div>
              </div>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 12 }}>
              <div>
                <h3 style={{ margin: "0 0 6px", fontSize: 14 }}>What it learned this week</h3>
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 14, lineHeight: 1.5 }}>
                  {report.learnedThisWeek.map((line, i) => <li key={i}>{line}</li>)}
                </ul>
              </div>
              <div>
                <h3 style={{ margin: "0 0 6px", fontSize: 14 }}>What it needs from you most</h3>
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 14, lineHeight: 1.5 }}>
                  {report.needsMost.map((line, i) => <li key={i}>{line}</li>)}
                </ul>
              </div>
            </div>

            <div style={{ marginTop: 12 }}>
              <h3 style={{ margin: "0 0 6px", fontSize: 14 }}>Most common mistakes</h3>
              {report.mostCommonMistakes.length === 0 ? (
                <p style={{ margin: 0, fontSize: 13, color: "var(--muted, #9aa3b5)" }}>No mistakes recorded yet.</p>
              ) : (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                  {report.mostCommonMistakes.map((m) => (
                    <span key={m.field} style={{ padding: "6px 10px", borderRadius: 8, background: "var(--surface-2, #1f2430)", fontSize: 13 }}>
                      <strong>{m.label}</strong>: {m.count}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </section>

          {/* 2. PICTURE MEMORY */}
          <section style={cardStyle} aria-labelledby="picture-memory-heading">
            <h2 id="picture-memory-heading" style={{ margin: "0 0 8px", fontSize: 18 }}>Picture Memory</h2>
            {!pic?.setup ? (
              <div>
                <p style={{ margin: "0 0 8px", fontWeight: 700, color: "#fcd34d" }}>picture memory not set up</p>
                <p style={{ margin: "0 0 8px", fontSize: 14 }}>
                  The scanner keeps working as it does now. When you approve, run this one resumable command on your PC (refuses automatically if free disk would fall under 5 GB):
                </p>
                <pre style={{ padding: 10, borderRadius: 8, background: "#0f131b", overflowX: "auto", fontSize: 13, margin: "0 0 8px" }}>
                  {pic?.approveCommand || "python scripts/card_brain_setup.py --approve --delete-images"}
                </pre>
                {pic?.setupPlan && (
                  <div style={{ fontSize: 13, color: "var(--muted, #9aa3b5)" }}>
                    Free disk now: <strong>{pic.setupPlan.freeDiskGB} GB</strong> · Estimated disk used: <strong>{pic.setupPlan.estimatedDiskMB} MB</strong> · Safety floor: <strong>5.0 GB</strong>
                    <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                      {(pic.setupPlan.sources || []).map((s) => (
                        <li key={s.id}>{s.name} (~{s.estimatedMB} MB)</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            ) : (
              <p style={{ margin: 0, fontSize: 14 }}>
                Ready: <strong>{pic.cardCount.toLocaleString()}</strong> official English cards indexed ({pic.model}, {pic.vectorDim}-dim numpy file). Always paired with SIFT + print check — never confirms alone.
              </p>
            )}
          </section>

          {/* 3. HONEST CONFIDENCE */}
          <section style={cardStyle} aria-labelledby="confidence-heading">
            <h2 id="confidence-heading" style={{ margin: "0 0 8px", fontSize: 18 }}>Honest Confidence</h2>
            <p style={{ margin: "0 0 10px", fontSize: 15 }}>
              When scanner said &ldquo;sure&rdquo;: <strong>{conf?.calibration?.headline}</strong>
              {conf?.calibration?.stillLearning ? ` (${conf.calibration.checkedCount} of 30 checked)` : ""}
            </p>
            <p style={{ margin: "0 0 10px", fontSize: 13, color: "var(--muted, #9aa3b5)" }}>
              Current checks: min SIFT score {conf?.policy?.pictureMatchMin ?? 90}, min sharpness {conf?.policy?.minSharpness ?? 25}, force ask owner: {conf?.policy?.forceAskOwner ? "Yes (auto-tightened)" : "No"}. Can tighten by itself; never loosens without your yes.
            </p>
            {conf?.pendingLoosen && (
              <div style={{ padding: 12, borderRadius: 10, background: "#172554", border: "1px solid #60a5fa", marginBottom: 10 }}>
                <p style={{ margin: "0 0 8px", fontSize: 14 }}>{conf.pendingLoosen.message}</p>
                <button
                  type="button"
                  style={primaryBtnStyle}
                  disabled={busyAction === "approve_loosen"}
                  onClick={async () => {
                    const out = await runAction("approve_loosen", { ownerApproved: true }, "Approved loosening confidence checks.");
                    if (out) await load();
                  }}
                >
                  Yes, loosen checks
                </button>
              </div>
            )}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: 10 }}>
              {[
                ["By reader", conf?.calibration?.byReader || []],
                ["By set age", conf?.calibration?.bySetAge || []],
                ["By finish", conf?.calibration?.byFinish || []],
                ["By photo quality", conf?.calibration?.byPhotoQuality || []],
              ].map(([title, rows]) => (
                <div key={title} style={{ padding: 10, borderRadius: 8, background: "var(--surface-2, #1f2430)" }}>
                  <strong style={{ fontSize: 13 }}>{title}</strong>
                  {rows.length === 0 ? (
                    <p style={{ margin: "6px 0 0", fontSize: 12, color: "var(--muted, #9aa3b5)" }}>still learning</p>
                  ) : (
                    <ul style={{ margin: "6px 0 0", paddingLeft: 16, fontSize: 12 }}>
                      {rows.map((r) => (
                        <li key={r.key}>{r.key}: {r.label} ({r.right}/{r.total})</li>
                      ))}
                    </ul>
                  )}
                </div>
              ))}
            </div>
          </section>

          {/* 4. CORRECTION MEMORY */}
          <section style={cardStyle} aria-labelledby="corrections-heading">
            <h2 id="corrections-heading" style={{ margin: "0 0 8px", fontSize: 18 }}>Correction Memory</h2>
            <p style={{ margin: "0 0 10px", fontSize: 13, color: "var(--muted, #9aa3b5)" }}>
              Every confirmed fix is saved here. Newer answers win. One wrong tap can be undone or deleted anytime.
            </p>
            {(data.corrections || []).length === 0 ? (
              <p style={{ margin: 0, fontSize: 14, color: "var(--muted, #9aa3b5)" }}>No confirmed fixes saved yet. Confirm cards on Card Scan to teach Card Brain.</p>
            ) : (
              <div style={{ display: "grid", gap: 8 }}>
                {data.corrections.slice(0, 15).map((c) => (
                  <div key={c.id} style={{ padding: 10, borderRadius: 8, background: "var(--surface-2, #1f2430)", display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                    <div style={{ fontSize: 13 }}>
                      <strong>{c.confirmedSnapshot?.name || "Card"}</strong> ({c.confirmedSnapshot?.set || "—"} #{c.confirmedSnapshot?.number || "—"})
                      {c.wrongFields?.length > 0 ? (
                        <span style={{ color: "#fcd34d" }}> · Fixed: {c.wrongFields.join(", ")}</span>
                      ) : (
                        <span style={{ color: "#34d399" }}> · Scanner was right</span>
                      )}
                      <div style={{ fontSize: 12, color: "var(--muted, #9aa3b5)" }}>
                        Reader: {c.readerUsed} · {c.finish || "—"} · {c.split === "eval" ? "Private test set" : "Memory"}
                      </div>
                    </div>
                    <div style={{ display: "flex", gap: 6 }}>
                      <button type="button" style={btnStyle} disabled={busyAction === `undo-${c.id}`} onClick={() => undoCorrection(c.id)}>Undo</button>
                      <button type="button" style={btnStyle} disabled={busyAction === `del-${c.id}`} onClick={() => deleteCorrection(c.id)}>Delete</button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* 5. PRICE MEMORY */}
          <section style={cardStyle} aria-labelledby="price-memory-heading">
            <h2 id="price-memory-heading" style={{ margin: "0 0 8px", fontSize: 18 }}>Price Memory (7 / 30 / 90 days)</h2>
            <p style={{ margin: "0 0 10px", fontSize: 13, color: "var(--muted, #9aa3b5)" }}>
              Tracks daily prices for your vault, open offers, and watch list. Missing days always stay missing — never filled in. Sold prices: not connected.
            </p>
            <form onSubmit={handleAddWatchlist} style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 8, marginBottom: 12 }}>
              <input style={inputStyle} placeholder="Card name to watch" value={watchName} onChange={(e) => setWatchName(e.target.value)} />
              <input style={inputStyle} placeholder="Set (optional)" value={watchSet} onChange={(e) => setWatchSet(e.target.value)} />
              <input style={inputStyle} placeholder="Number (optional)" value={watchNumber} onChange={(e) => setWatchNumber(e.target.value)} />
              <button type="submit" style={primaryBtnStyle} disabled={busyAction === "add_watchlist"}>Add to watch list</button>
            </form>

            {(data.priceMemory?.cards || []).length === 0 ? (
              <p style={{ margin: "0 0 12px", fontSize: 14, color: "var(--muted, #9aa3b5)" }}>No tracked cards yet.</p>
            ) : (
              <div style={{ display: "grid", gap: 8, marginBottom: 12 }}>
                {data.priceMemory.cards.slice(0, 12).map((c) => (
                  <div key={c.cardKey} style={{ padding: 10, borderRadius: 8, background: "var(--surface-2, #1f2430)" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 6 }}>
                      <strong>{c.name} {c.set ? `(${c.set})` : ""}</strong>
                      <span style={{ fontSize: 13 }}>
                        {c.history.latestPrice != null ? `$${c.history.latestPrice.toFixed(2)}` : "No daily price yet"} · {(c.origins || []).join(", ")}
                      </span>
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 6 }}>
                      <MoveBadge label="7d" move={c.history.movement?.days7} />
                      <MoveBadge label="30d" move={c.history.movement?.days30} />
                      <MoveBadge label="90d" move={c.history.movement?.days90} />
                    </div>
                    {c.history.jumpFlag && (
                      <p style={{ margin: "6px 0 0", fontSize: 12, color: "#fcd34d", fontWeight: 700 }}>{c.history.jumpReason}</p>
                    )}
                  </div>
                ))}
              </div>
            )}

            <form onSubmit={handlePlanArchive} style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
              <input
                style={{ ...inputStyle, flex: "1 1 220px" }}
                placeholder="TCGCSV archive days (YYYY-MM-DD, comma separated)"
                value={archiveDays}
                onChange={(e) => setArchiveDays(e.target.value)}
              />
              <button type="submit" style={btnStyle} disabled={busyAction === "plan_archive_days"}>Plan archive download</button>
            </form>
            {archivePlan?.command && (
              <div style={{ marginTop: 8, fontSize: 13 }}>
                <div>Estimated size: ~{archivePlan.estimatedMB} MB (~4 MB/day). Approve and run on your PC:</div>
                <pre style={{ padding: 8, borderRadius: 8, background: "#0f131b", overflowX: "auto", fontSize: 12, margin: "6px 0 0" }}>{archivePlan.command}</pre>
              </div>
            )}
          </section>

          {/* 6. RESULT MEMORY & RULE SUGGESTIONS */}
          <section style={cardStyle} aria-labelledby="results-heading">
            <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 8 }}>
              <h2 id="results-heading" style={{ margin: 0, fontSize: 18 }}>Result Memory &amp; Buying Rule Ideas</h2>
              <button
                type="button"
                style={btnStyle}
                disabled={busyAction === "sync_own_sales"}
                onClick={async () => {
                  const out = await runAction("sync_own_sales", {}, "Checked your real eBay sales.");
                  if (out) await load();
                }}
              >
                {busyAction === "sync_own_sales" ? "Checking sales..." : "Match my eBay sales"}
              </button>
            </div>
            <p style={{ margin: "0 0 10px", fontSize: 13, color: "var(--muted, #9aa3b5)" }}>
              Real sales matched: <strong>{data.resultMemory?.summary?.realSalesCount || 0}</strong> · Expected: {formatCents(data.resultMemory?.summary?.expectedTotalCents || 0)} · Actual sold: {formatCents(data.resultMemory?.summary?.actualSoldTotalCents || 0)}
              {data.resultMemory?.summary?.avgDaysToSell != null ? ` · Avg ${data.resultMemory.summary.avgDaysToSell} days to sell` : ""}. Needs at least 10 real sales before suggesting a rule change. Nothing changes until you tap Yes.
            </p>

            {(data.resultMemory?.suggestions || []).filter((s) => s.status === "pending").length === 0 ? (
              <p style={{ margin: 0, fontSize: 14, color: "var(--muted, #9aa3b5)" }}>
                No pending buying rule suggestions yet.
              </p>
            ) : (
              <div style={{ display: "grid", gap: 10 }}>
                {data.resultMemory.suggestions.filter((s) => s.status === "pending").map((s, idx) => (
                  <div key={s.id || idx} style={{ padding: 12, borderRadius: 10, background: "var(--surface-2, #1f2430)", border: "1px solid #3b82f6" }}>
                    <strong>{s.summary}</strong>
                    <p style={{ margin: "4px 0 8px", fontSize: 13 }}>{s.actionText || `Rule: ${s.rule_key || s.ruleKey}`}</p>
                    <details style={{ marginBottom: 8, fontSize: 12 }}>
                      <summary style={{ cursor: "pointer" }}>See all {s.sale_count ?? s.saleCount} real sales behind this suggestion</summary>
                      <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                        {(s.evidence_sales || s.evidenceSales || []).map((sale, si) => (
                          <li key={si}>{sale.cardTitle}: planned {formatCents(sale.expectedSaleCents)}, sold {formatCents(sale.actualSoldCents)}{sale.soldAt ? ` (${String(sale.soldAt).slice(0, 10)})` : ""}</li>
                        ))}
                      </ul>
                    </details>
                    <div style={{ display: "flex", gap: 8 }}>
                      <button
                        type="button"
                        style={primaryBtnStyle}
                        disabled={busyAction === "approve_rule_suggestion"}
                        onClick={async () => {
                          const out = await runAction("approve_rule_suggestion", { suggestion: s, ownerApproved: true }, "Updated your buying rule.");
                          if (out) await load();
                        }}
                      >
                        Yes, update rule
                      </button>
                      {s.id && (
                        <button
                          type="button"
                          style={btnStyle}
                          onClick={async () => {
                            const out = await runAction("dismiss_rule_suggestion", { id: s.id }, "Dismissed suggestion.");
                            if (out) await load();
                          }}
                        >
                          Dismiss
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* 7. NEW SETS WEEKLY CHECK */}
          <section style={cardStyle} aria-labelledby="new-sets-heading">
            <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 8 }}>
              <h2 id="new-sets-heading" style={{ margin: 0, fontSize: 18 }}>New Sets (Weekly Check)</h2>
              <button
                type="button"
                style={btnStyle}
                disabled={busyAction === "check_new_sets"}
                onClick={async () => {
                  const out = await runAction("check_new_sets", {}, "Checked free catalog for new English sets.");
                  if (out) await load();
                }}
              >
                {busyAction === "check_new_sets" ? "Checking..." : "Check for new sets"}
              </button>
            </div>
            <p style={{ margin: "0 0 8px", fontSize: 13, color: "var(--muted, #9aa3b5)" }}>
              Last checked: {data.newSets?.lastCheckedAt ? new Date(data.newSets.lastCheckedAt).toLocaleDateString() : "Never"}
              {data.newSets?.dueForWeeklyCheck ? " (due for weekly check)" : ""}.
            </p>
            {(data.newSets?.newSets || []).length > 0 && (
              <div>
                <p style={{ margin: "0 0 6px", fontSize: 14 }}>
                  {data.newSets.newSets.length} set(s) waiting for your yes:
                </p>
                <ul style={{ margin: "0 0 8px", paddingLeft: 18, fontSize: 13 }}>
                  {data.newSets.newSets.slice(0, 10).map((s) => (
                    <li key={s.id}>{s.name} ({s.cardCount} cards, ~{s.estimatedMB} MB)</li>
                  ))}
                </ul>
                {data.newSets.approveCommand && (
                  <pre style={{ padding: 8, borderRadius: 8, background: "#0f131b", overflowX: "auto", fontSize: 12, margin: 0 }}>
                    {data.newSets.approveCommand}
                  </pre>
                )}
              </div>
            )}
          </section>

          {/* 8. GRADE HINT (PHOTO CHECK ONLY) */}
          <section style={cardStyle} aria-labelledby="grade-hint-heading">
            <h2 id="grade-hint-heading" style={{ margin: "0 0 6px", fontSize: 18 }}>Photo Check (&ldquo;Look Here&rdquo;)</h2>
            <p style={{ margin: "0 0 10px", fontSize: 13, color: "var(--muted, #9aa3b5)" }}>
              Photo check only: measures centering and flags glare, blur, and visible corner wear. Never gives a predicted grade and never enters Buy Offer math.
            </p>
            <label style={{ ...btnStyle, display: "inline-flex", alignItems: "center" }}>
              <input
                ref={hintInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                style={{ display: "none" }}
                onChange={(e) => handleGradeHintPhoto(e.target.files?.[0])}
              />
              {busyAction === "grade_hint_photo" ? "Checking photo..." : "Check a card photo"}
            </label>
            {gradeHint && (
              <div style={{ marginTop: 10, padding: 12, borderRadius: 8, background: "var(--surface-2, #1f2430)", fontSize: 13 }}>
                <div>
                  <strong>Centering:</strong> L/R {gradeHint.centering?.leftRight || "not measured"} · T/B {gradeHint.centering?.topBottom || "not measured"}
                </div>
                <div style={{ marginTop: 4 }}>
                  <strong>Blur sharpness:</strong> {gradeHint.blur?.sharpness ?? "—"} · <strong>Glare:</strong> {gradeHint.glare?.flagged ? `flagged (${(gradeHint.glare.fraction * 100).toFixed(1)}%)` : "low"}
                </div>
                {(gradeHint.lookHere || []).length === 0 ? (
                  <p style={{ margin: "8px 0 0", color: "#34d399" }}>No obvious glare, blur, centering, or corner spots flagged. Still inspect in hand.</p>
                ) : (
                  <ul style={{ margin: "8px 0 0", paddingLeft: 18 }}>
                    {gradeHint.lookHere.map((item, idx) => (
                      <li key={idx}><strong>{item.label}:</strong> {item.message}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </section>
        </>
      )}
    </main>
  );
}
